"""Prepare the EXISTING synthetic QA actor; not a test runner or new cohort.

Host-only adapter. Credentials remain in the existing private file, never sent
to Docker or printed. Root/app wrapper supplies the existing QA lock/evidence.
Default is read-only preflight; --apply adds only missing fixture authority.
"""

import argparse
import hashlib
import json
import re
import subprocess
import uuid
from pathlib import Path

PROJECT = "tfm-platform-qa-63356fc05c24"
BACKEND = PROJECT + "-backend-1"
IMAGE = "sha256:5eb49e718fbf21ab4eda111a9f493701c47b4893a0a5e24fce081e6b682a6df9"
FRONTEND_IMAGE = (
    "sha256:2e6c5fa379187d28ec0d979fff3f82574a421f9536cb5ad0f4c6e8a628369cfd"
)
FIXTURE = Path(
    "E:/Maestria/TFM/.local-runtime/qa/63356fc05c24/fixtures/platform/accounts.json"
)

PROGRAM = r"""
import json,os,sys,uuid
os.environ.setdefault("DJANGO_SETTINGS_MODULE","config.settings")
import django
django.setup()
from django.conf import settings
from django.db import transaction
from django.db.migrations.recorder import MigrationRecorder
from access.authorization import ADMIN_CAPABILITIES
from access.models import Area,AuditEvent,Grant,Membership,Scope,User
from access.access_request_queries import authorized_area_ids
from notifications.models import NotificationPreference
class Guard(Exception):pass
def require(value,code):
    if not value:raise Guard(code)
try:
    data=json.load(sys.stdin)
    require(settings.ACCESS_MAIL_MODE=="capture" and not settings.ACCESS_MAIL_WORKER,"capture-api-required")
    db=settings.DATABASES["default"]
    require(db["HOST"]=="postgres" and db["NAME"]=="tfm_local","qa-database-identity-mismatch")
    migrations=MigrationRecorder.Migration.objects
    require(migrations.filter(app="access",name="0014_accessrequest_accessrequestarea_and_more").exists(),"access0014-required")
    require(migrations.filter(app="notifications",name="0005_notification_access_request_alter_notification_kind_and_more").exists(),"notifications0005-required")
    with transaction.atomic():
        actor=User.objects.select_for_update().only("id","email","status","archived_at","session_epoch","scope_id").get(pk=data["actor_id"])
        issuer=User.objects.only("id","email","status","archived_at").get(pk=data["issuer_id"])
        require(actor.email==data["actor_email"] and issuer.email==data["issuer_email"],"existing-cohort-identity-mismatch")
        require(actor.status=="active" and actor.archived_at is None and issuer.status=="active" and issuer.archived_at is None,"active-synthetic-actors-required")
        old_areas=list(Area.objects.order_by("pk").values("id","code","name","scope_id"))
        areas=list(Area.objects.select_for_update().filter(code__in=["COM","STC"]).order_by("code"))
        missing_codes=sorted({"COM","STC"}-{a.code for a in areas})
        user_count=User.objects.count();epoch=actor.session_epoch;original_scope=actor.scope_id
        preferences=NotificationPreference.objects.filter(owner=actor).first()
        require(preferences is None or preferences.preferences.get("invitations") is True,"existing-invitations-preference-disabled")
        if data["apply"]:
            for code in missing_codes:
                scope=Scope.objects.create(name="QA access-request "+data["cohort_id"]+" "+code)
                areas.append(Area.objects.create(scope=scope,code=code,name="Área sintética QA "+code))
            areas.sort(key=lambda area:area.code)
        memberships=[];grants=[]
        for area in areas:
            membership=Membership.objects.filter(user=actor,area=area,ended_at=None).first()
            require(membership is None or membership.role=="administrator","existing-role-would-need-mutation")
            if membership is None:memberships.append(area)
            for capability in sorted(ADMIN_CAPABILITIES):
                grant=Grant.objects.filter(user=actor,scope=area.scope,resource=None,capability=capability,revoked_at=None).first()
                require(grant is None or grant.delegable,"existing-grant-would-need-mutation")
                if grant is None:grants.append((area,capability))
        created_preferences=False
        if data["apply"]:
            for area in memberships:
                Membership.objects.create(user=actor,area=area,role="administrator",created_by=issuer)
            for area,capability in grants:
                Grant.objects.create(user=actor,scope=area.scope,resource=None,capability=capability,
                    delegable=True,granted_by=issuer,reason="QA access-request browser fixture; same synthetic cohort")
            if preferences is None:
                NotificationPreference.objects.create(owner=actor)
                created_preferences=True
            require(set(authorized_area_ids(actor).values_list("pk",flat=True))=={a.pk for a in areas},"review-authority-not-ready")
            AuditEvent.objects.create(actor=issuer,account=actor,action="security.fixture.access_request",outcome="success",
                details={"cohort_id":data["cohort_id"],"created_areas":len(missing_codes),"created_memberships":len(memberships),"created_grants":len(grants)})
            actor.refresh_from_db(fields=["session_epoch","scope_id"])
            require(actor.session_epoch==epoch and actor.scope_id==original_scope and User.objects.count()==user_count,"identity-scope-or-epoch-changed")
            require(list(Area.objects.filter(pk__in=[row["id"] for row in old_areas]).order_by("pk").values("id","code","name","scope_id"))==old_areas,"previous-area-mutated")
        result={"status":"ready" if data["apply"] else "preflight_ok","admin_profile":data["profile"],
            "actor_id":str(actor.pk),"existing_cohort":data["cohort_id"],"areas":[{"id":str(a.pk),"code":a.code} for a in areas],
            "new_area_codes":missing_codes,"new_scopes":len(missing_codes),
            "memberships_to_add":len(memberships)+(len(missing_codes) if not data["apply"] else 0),
            "grants_to_add":len(grants)+(len(missing_codes)*len(ADMIN_CAPABILITIES) if not data["apply"] else 0),"applied":data["apply"],
            "created_preferences":created_preferences,"users_created":0,"passwords_changed":0,"epochs_changed":0,"quota_operations":0,
            "previous_areas_preserved":len(old_areas),"previous_user_scope_preserved":True}
    print(json.dumps(result))
except Guard as failure:
    print(json.dumps({"status":"failed","guard":str(failure)}));sys.exit(1)
except Exception:
    print(json.dumps({"status":"failed","guard":"private-fixture-preparation-error-details-omitted"}));sys.exit(1)
"""


def identity(container, image, service):
    result = subprocess.run(
        [
            "docker",
            "inspect",
            "--format",
            '{{.Image}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}',
            container,
        ],
        capture_output=True,
        text=True,
        timeout=15,
        check=False,
    )
    if result.returncode or result.stdout.strip() != f"{image}|{PROJECT}|{service}":
        raise ValueError("approved-qa-container-identity-required")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--admin-profile", required=True)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    if not re.fullmatch(r"(?:profiles|team_profiles)\.[a-z_]+", args.admin_profile):
        raise ValueError("explicit-existing-admin-profile-required")
    repo = Path(__file__).resolve().parents[2]
    checkpoint = json.loads(
        (
            repo / ".artifacts/access-request119-qa-stage-plan.json.execution.json"
        ).read_text("utf-8-sig")
    )
    if (
        checkpoint.get("status") != "passed"
        or checkpoint.get("stage") != "complete"
        or checkpoint.get("project") != PROJECT
        or checkpoint.get("writers_stopped") is not False
    ):
        raise ValueError("completed-qa-stage-required")
    if FIXTURE.resolve(strict=True) != FIXTURE.absolute():
        raise ValueError("private-fixture-redirect-not-allowed")
    # Read privately inside the fixture adapter, never in shell output.
    fixture = json.loads(FIXTURE.read_text("utf-8-sig"))
    cohort = fixture["run_id"]
    if not re.fullmatch(r"[a-f0-9]{32}", cohort):
        raise ValueError("existing-synthetic-cohort-required")
    group, name = args.admin_profile.split(".")
    actor = fixture[group][name]
    issuer = fixture["profiles"]["admin"]
    for user in (actor, issuer):
        uuid.UUID(user["id"])
        if cohort not in user["email"] or not user["email"].endswith(
            "@acceptance.test"
        ):
            raise ValueError("same-existing-synthetic-cohort-required")
    identity(BACKEND, IMAGE, "backend")
    identity(PROJECT + "-frontend-1", FRONTEND_IMAGE, "frontend")
    payload = {
        "actor_id": actor["id"],
        "actor_email": actor["email"],
        "issuer_id": issuer["id"],
        "issuer_email": issuer["email"],
        "cohort_id": cohort,
        "profile": args.admin_profile,
        "apply": args.apply,
    }
    result = subprocess.run(
        ["docker", "exec", "-i", BACKEND, "python", "-c", PROGRAM],
        input=json.dumps(payload),
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    if result.returncode:
        try:
            guard = json.loads(result.stdout)["guard"]
        except (ValueError, KeyError):
            guard = "private-docker-fixture-error-details-omitted"
        raise ValueError(guard)
    safe = json.loads(result.stdout)
    safe["fixture_file_sha256"] = hashlib.sha256(FIXTURE.read_bytes()).hexdigest()
    print(json.dumps(safe))


if __name__ == "__main__":
    try:
        main()
    except (
        ValueError,
        KeyError,
        TypeError,
        OSError,
        RuntimeError,
        subprocess.SubprocessError,
    ) as failure:
        # Only local, predefined guard messages are public diagnostics.
        code = (
            str(failure)
            if isinstance(failure, ValueError)
            else "private-fixture-error-details-omitted"
        )
        print(json.dumps({"status": "failed", "guard": code}))
        raise SystemExit(1) from None
