"""Bounded, deterministic CSV/ZIP downloads; original PSI cells remain unchanged."""

import csv
import io
import unicodedata
import zipfile

from access.audit import event
from access.context import resolve_actor
from access.errors import AccessError
from maestras.public import authorize_workload_source

from .batch_services import describe, record

MAX_EXPORT_BYTES = 128 * 1024 * 1024


def safe_cell(value):
    text = "" if value is None else str(value)
    checked = unicodedata.normalize("NFKC", text).lstrip(" \t\r\n\v\f\ufeff")
    if checked.startswith(("=", "+", "-", "@")) or (text and ord(text[0]) < 32):
        return "'" + text
    return text


def csv_line(values):
    line = io.StringIO(newline="")
    csv.writer(line).writerow([safe_cell(value) for value in values])
    return line.getvalue().encode("utf-8")


def download(context, identifier, group_id=None):
    batch = record(context, identifier)
    authorize_workload_source(context, batch.source, export=True)
    selected = [group for group in batch.groups if group_id is None or group["id"] == group_id]
    if not selected:
        raise AccessError("not_found", 404)
    metadata = {group["id"]: group for group in describe(context, batch)["groups"]}
    positions = {position: group["id"] for group in selected for position in group["positions"]}
    header = b"\xef\xbb\xbf" + csv_line(batch.load.headers)
    streams = {group["id"]: io.BytesIO() for group in selected}
    for stream in streams.values():
        stream.write(header)
    size = len(header) * len(streams)
    if size > MAX_EXPORT_BYTES:
        raise AccessError("conflict", 409, "La descarga supera 128 MiB. Descarga por back.")
    found = 0
    for row in (
        batch.load.rows.filter(category="recepcionados")
        .order_by("position")
        .values("position", "values")
        .iterator(chunk_size=500)
    ):
        key = positions.get(row["position"])
        if key is None:
            continue
        serialized = csv_line(row["values"])
        size += len(serialized)
        if size > MAX_EXPORT_BYTES:
            raise AccessError("conflict", 409, "La descarga supera 128 MiB. Descarga por back.")
        streams[key].write(serialized)
        found += 1
    if found != len(positions):
        raise AccessError("conflict", 409, "Los registros de esta carga no están completos.")
    if group_id:
        content = streams[group_id].getvalue()
        filename, mime = metadata[group_id]["filename"], "text/csv; charset=utf-8"
    else:
        output = io.BytesIO()
        with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED, compresslevel=1) as archive:
            for key, stream in streams.items():
                entry = zipfile.ZipInfo(metadata[key]["filename"])
                entry.compress_type = zipfile.ZIP_DEFLATED
                archive.writestr(entry, stream.getvalue(), compresslevel=1)
        content = output.getvalue()
        filename, mime = f"Cargas_de_Trabajo_{batch.pk}.zip", "application/zip"
    if len(content) > MAX_EXPORT_BYTES:
        raise AccessError("conflict", 409, "La descarga supera 128 MiB. Descarga por back.")
    actor = resolve_actor(context)
    authorize_workload_source(context, batch.source, export=True)
    event(
        context.audit(actor),
        "workloads.download",
        details={"batch_id": str(batch.pk), "groups": len(selected), "records": found},
    )
    return content, filename, mime
