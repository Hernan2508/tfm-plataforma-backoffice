"""Durable references, short claims and fenced completion; no implicit system authority."""

import hashlib
import hmac
import json
from datetime import timedelta
from types import SimpleNamespace
from uuid import uuid4

from django.conf import settings
from django.db import transaction
from django.db.models import F

from access import clock
from access.context import OperationContext, resolve_actor
from access.errors import AccessError
from access.validation import identifier
from maestras.public import (
    authorize_job,
    commit_job,
    compute_job,
    job_storage_usage,
    read_job_file,
    snapshot_job,
    store_job_file,
)

from .models import JobArtifact, OperationJob
from .observability import job_log
from .scheduling import clear_idle_owner, lock_scheduler, reconcile, select_job

ERRORS = {
    "validation_error": (
        "No se pudo revisar el archivo. Comprueba que contenga registros y coincida con la plantilla. "
        "Si es CSV, guárdalo en UTF-8 y separado por comas."
    ),
    "conflict": "El contexto cambió. Inicia otra operación.",
    "forbidden": "El acceso dejó de estar autorizado.",
    "not_found": "El recurso ya no está disponible.",
    "service_unavailable": "La operación no pudo completarse.",
}


def fingerprint(data):
    return hmac.new(
        settings.SECRET_KEY.encode(),
        json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode(),
        hashlib.sha256,
    ).hexdigest()


def dto(job):
    return {
        "id": str(job.pk),
        "kind": job.kind,
        "status": job.status,
        "progress": {"completed": job.completed, "total": job.total, "phase": job.phase},
        "created_at": job.created_at.isoformat(),
        "updated_at": job.updated_at.isoformat(),
        "cancel_requested": job.cancel_requested,
        "result": job.result,
        "error": {"code": job.error_code, "message": ERRORS[job.error_code]}
        if job.error_code
        else None,
    }


def owned(context, job_id, *, lock=False):
    actor = resolve_actor(context)
    query = OperationJob.objects.select_for_update() if lock else OperationJob.objects
    job = query.filter(
        pk=identifier(job_id), owner_id=actor.pk, actor_epoch=context.session_epoch
    ).first()
    if job is None:
        raise AccessError("not_found", 404)
    # Recheck authority without requiring obsolete revisions on an idempotent replay.
    authorize_job(context, job.master_id, job.context)
    return job


def enqueue(context, master_id, payload, *, content=None, file_format=None):
    request_id = identifier(payload["request_id"])
    canonical = {"master_id": str(master_id), "payload": payload}
    if content is not None:
        canonical.update(upload_sha256=hashlib.sha256(content).hexdigest(), format=file_format)
    digest = fingerprint(canonical)
    with transaction.atomic():
        resolve_actor(context, for_update=True)
        previous = OperationJob.objects.filter(
            owner_id=context.actor_id, request_id=request_id
        ).first()
        if previous:
            previous = owned(context, previous.pk)
            if previous.payload_hash != digest:
                raise AccessError("conflict", 409)
            return previous
        authorize_job(context, master_id, payload, check_revision=True)
        lock_scheduler()
        active = OperationJob.objects.filter(status__in=["queued", "running"])
        owner_jobs = active.filter(owner_id=context.actor_id)
        # Reserve one maximum output per active job, even when total is not known yet.
        # Originals, completed artifacts and orphans count toward physical storage.
        if (
            owner_jobs.count() >= settings.JOBS_PENDING_PER_OWNER
            or active.count() >= settings.JOBS_PENDING_GLOBAL
            or (owner_jobs.count() + 1) * 16 * 1024 * 1024 > settings.JOBS_PENDING_BYTES_PER_OWNER
            or job_storage_usage() + (active.count() + 1) * 16 * 1024 * 1024 + len(content or b"")
            > settings.JOBS_STORAGE_BYTES
        ):
            raise AccessError(
                "service_unavailable", 503, "Capacidad temporal de trabajos alcanzada."
            )
        path = sha = None
        if content is not None:
            path, sha = store_job_file(content, file_format)
        job = OperationJob.objects.create(
            owner_id=context.actor_id,
            master_id=master_id,
            request_id=request_id,
            payload_hash=digest,
            context=payload,
            kind=payload["kind"],
            actor_epoch=context.session_epoch,
            correlation_id=context.correlation_id,
        )
        if path:
            JobArtifact.objects.create(
                job=job,
                kind="input",
                format=file_format,
                private_path=path,
                sha256=sha,
                byte_count=len(content),
            )
        reconcile()
        return job


def cancel(context, job_id):
    with transaction.atomic():
        resolve_actor(context, for_update=True)
        lock_scheduler()
        job = owned(context, job_id, lock=True)
        if job.status not in {"queued", "running"}:
            raise AccessError("conflict", 409)
        job.cancel_requested = True
        if job.status == "queued":
            job.status, job.phase = "cancelled", "done"
        job.revision += 1
        job.updated_at = clock.now()
        job.save(update_fields=["cancel_requested", "status", "phase", "revision", "updated_at"])
        clear_idle_owner(job.owner_id)
        return job


def claim():
    with transaction.atomic():
        lock_scheduler()
        # Effects and succeeded state commit together. An expired claim cannot have committed
        # partial domain effects. Requeue with a new fencing token only while still running.
        OperationJob.objects.filter(status="running", lease_until__lte=clock.now()).update(
            status="queued", claim_token=None
        )
        job = select_job()
        if not job:
            return None
        job.status, job.phase, job.claim_token = "running", "preparing", uuid4()
        job.attempts += 1
        job.lease_until = clock.now() + timedelta(seconds=60)
        job.updated_at = clock.now()
        job.save(
            update_fields=[
                "status",
                "phase",
                "claim_token",
                "attempts",
                "lease_until",
                "updated_at",
            ]
        )
        return job


class Cancelled(Exception):
    pass


def progress(job, completed, total):
    with transaction.atomic():
        current = (
            OperationJob.objects.select_for_update()
            .filter(pk=job.pk, claim_token=job.claim_token, status="running")
            .first()
        )
        if current is None or current.cancel_requested:
            raise Cancelled()
        current.completed = max(current.completed, completed)
        current.total = total
        current.phase = "processing"
        current.lease_until = clock.now() + timedelta(seconds=60)
        current.updated_at = clock.now()
        current.save(update_fields=["completed", "total", "phase", "lease_until", "updated_at"])


def process_once():
    job = claim()
    if job is None:
        return False
    context = OperationContext(job.owner_id, job.actor_epoch, job.correlation_id, job.pk)
    job_log(job, "running")
    payload = dict(job.context)
    payload["_master_id"] = str(job.master_id)
    try:
        owned(context, job.pk)
        snap = snapshot_job(
            context, job.master_id, payload, checkpoint=lambda n, total: progress(job, n, total)
        )
        artifact = job.artifacts.filter(kind="input").first()
        content = (
            read_job_file(
                SimpleNamespace(original_path=artifact.private_path, sha256=artifact.sha256)
            )
            if artifact
            else None
        )
        computed = compute_job(
            payload,
            snap,
            content,
            artifact.format if artifact else None,
            lambda n, total: progress(job, n, total),
        )
        export_path = export_sha = None
        if job.kind == "export":
            export_path, export_sha = store_job_file(computed["content"], payload["format"])
        # Lock order actor -> master/draft/import -> job; effects + terminal state atomic.
        with transaction.atomic():
            authorize_job(context, job.master_id, payload, check_revision=True, write=True)
            current = (
                OperationJob.objects.select_for_update()
                .filter(pk=job.pk, claim_token=job.claim_token, status="running")
                .first()
            )
            if current is None or current.cancel_requested:
                raise Cancelled()
            current.phase = "finalizing"
            result = commit_job(
                context,
                job.master_id,
                payload,
                snap,
                computed,
                original_path=artifact.private_path if artifact else "",
                original_sha256=artifact.sha256 if artifact else "",
            )
            if job.kind == "export":
                expiry = clock.now() + timedelta(seconds=settings.JOB_ARTIFACT_TTL_SECONDS)
                JobArtifact.objects.create(
                    job=current,
                    kind="export",
                    format=payload["format"],
                    private_path=export_path,
                    sha256=export_sha,
                    byte_count=len(computed["content"]),
                    expires_at=expiry,
                )
                result = {
                    "download_url": f"/api/v1/jobs/{job.pk}/download",
                    "expires_at": expiry.isoformat(),
                }
            current.status, current.phase, current.result = "succeeded", "done", result
            current.updated_at, current.lease_until = clock.now(), None
            current.save(update_fields=["status", "phase", "result", "updated_at", "lease_until"])
    except Exception as exc:
        if isinstance(exc, Cancelled):
            code, status = "", "cancelled"
        elif isinstance(exc, AccessError):
            code = exc.code if exc.code in ERRORS else "forbidden"
            status = "failed"
        else:
            code, status = "service_unavailable", "failed"
        OperationJob.objects.filter(
            pk=job.pk, claim_token=job.claim_token, status="running"
        ).update(
            status=status,
            phase="done",
            error_code=code,
            updated_at=clock.now(),
            lease_until=None,
            revision=F("revision") + 1,
        )
    job.refresh_from_db()
    job_log(job, job.status)
    return True


def download(context, job_id):
    job = owned(context, job_id)
    if job.context.get("purpose") == "diagnostics":
        authorize_job(context, job.master_id, job.context, check_revision=True)
    if job.kind != "export" or job.status != "succeeded":
        raise AccessError("conflict", 409)
    artifact = job.artifacts.filter(kind="export").first()
    if artifact is None or artifact.expires_at <= clock.now():
        raise AccessError("not_found", 404)
    content = read_job_file(
        SimpleNamespace(original_path=artifact.private_path, sha256=artifact.sha256)
    )
    # Revalidate after private I/O before exposing bytes.
    owned(context, job_id)
    if job.context.get("purpose") == "diagnostics":
        authorize_job(context, job.master_id, job.context, check_revision=True)
    return content, artifact.format
