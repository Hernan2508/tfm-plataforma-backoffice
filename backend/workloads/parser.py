"""Bounded ZIP/CSV validation. Never extract paths or echo cell contents."""

import csv
import io
import stat
import zipfile
import zlib
from collections import Counter
from dataclasses import dataclass
from pathlib import PurePosixPath

MAX_ARCHIVE = 16 * 1024 * 1024
MAX_EXPANDED = 64 * 1024 * 1024
MAX_ROWS = 100_000
MAX_MEMBERS = 100


class InvalidArchive(ValueError):
    pass


@dataclass
class ParsedLoad:
    headers: list
    rows: list
    counts: dict
    files: int
    errors: list
    records: int
    omitted: int


def parse_archive(payload):
    if not payload or len(payload) > MAX_ARCHIVE:
        raise InvalidArchive("Selecciona un ZIP de hasta 16 MiB.")
    try:
        with zipfile.ZipFile(io.BytesIO(payload)) as archive:
            return _parse_members(archive)
    except (
        zipfile.BadZipFile,
        RuntimeError,
        NotImplementedError,
        UnicodeError,
        csv.Error,
        zlib.error,
        EOFError,
    ) as exc:
        raise InvalidArchive(
            "No se pudo leer el ZIP. Usa archivos CSV válidos en UTF-8, separados por comas."
        ) from exc


def _parse_members(archive):
    members = archive.infolist()
    if not members or len(members) > MAX_MEMBERS:
        raise InvalidArchive("El ZIP debe contener entre 1 y 100 archivos CSV.")
    total_bytes = 0
    rows = []
    headers = None
    counts = Counter(recepcionados=0, pendientes=0, otros=0)
    errors = {}
    names = set()
    files = 0
    records = 0
    omitted = 0

    def problem(code, message, member, row):
        group = errors.setdefault(
            code, {"code": code, "message": message, "count": 0, "examples": []}
        )
        group["count"] += 1
        if len(group["examples"]) < 10:
            group["examples"].append({"file": member, "row": row})

    for member in members:
        # ZipInfo normalizes backslashes on Windows and truncates NUL names.
        # Validate the unmodified name so host and Linux behavior agree.
        raw_name = member.orig_filename
        path = PurePosixPath(raw_name)
        if (
            path.is_absolute()
            or ".." in path.parts
            or "\\" in raw_name
            or ":" in raw_name
            or len(raw_name) > 240
            or any(ord(char) < 32 for char in raw_name)
            or stat.S_ISLNK(member.external_attr >> 16)
            or member.flag_bits & 1
            or member.filename in names
        ):
            raise InvalidArchive(
                "El ZIP contiene rutas, entradas repetidas o archivos no admitidos."
            )
        names.add(member.filename)
        if member.is_dir():
            continue
        if path.suffix.lower() != ".csv":
            raise InvalidArchive("El ZIP solo puede contener archivos CSV.")
        if member.file_size > MAX_EXPANDED - total_bytes:
            raise InvalidArchive("El contenido descomprimido supera 64 MiB.")
        # The actual read is bounded as well as the untrusted ZIP size metadata.
        with archive.open(member) as source:
            content = source.read(MAX_EXPANDED - total_bytes + 1)
        total_bytes += len(content)
        if total_bytes > MAX_EXPANDED:
            raise InvalidArchive("El contenido descomprimido supera 64 MiB.")
        text = content.decode("utf-8-sig")
        if "\x00" in text:
            raise InvalidArchive("Un CSV contiene caracteres no admitidos.")
        reader = csv.reader(io.StringIO(text, newline=""), strict=True)
        current = next(reader, [])
        normalized = [value.strip().casefold() for value in current]
        if (
            not current
            or len(current) > 150
            or any(not x or len(x) > 120 for x in current)
            or len(set(normalized)) != len(normalized)
            or "ticket" not in normalized
            or "estado" not in normalized
            or "requerimiento" not in normalized
        ):
            raise InvalidArchive(
                "Cada CSV debe tener cabeceras únicas e incluir Ticket, estado y requerimiento."
            )
        if headers is None:
            headers = current
        elif headers != current:
            raise InvalidArchive("Todos los CSV del ZIP deben tener las mismas columnas y orden.")
        ticket_index, state_index = normalized.index("ticket"), normalized.index("estado")
        requirement_index = normalized.index("requerimiento")
        files += 1
        for values in reader:
            if not values:
                continue
            records += 1
            if records > MAX_ROWS:
                raise InvalidArchive("La carga supera 100.000 registros.")
            row_number = reader.line_num
            if len(values) != len(headers):
                problem(
                    "columns",
                    "Cantidad de columnas distinta de la cabecera.",
                    member.filename,
                    row_number,
                )
            ticket = values[ticket_index].strip() if ticket_index < len(values) else ""
            if not ticket:
                problem("ticket_required", "Ticket es obligatorio.", member.filename, row_number)
            elif len(ticket) > 255:
                problem(
                    "ticket_length",
                    "Ticket supera el límite de 255 caracteres.",
                    member.filename,
                    row_number,
                )
            if len(values) == len(headers) and not values[requirement_index].strip():
                omitted += 1
                continue
            state = values[state_index].strip().casefold() if state_index < len(values) else ""
            category = {"pendiente": "pendientes", "recepcionado": "recepcionados"}.get(
                state, "otros"
            )
            counts[category] += 1
            rows.append(
                {
                    "ticket": ticket,
                    "category": category,
                    "source_file": member.filename,
                    "source_row": row_number,
                    "values": values,
                }
            )
    if not records:
        raise InvalidArchive("El ZIP no contiene registros de datos.")
    if not rows and not errors:
        raise InvalidArchive(
            f"Se omitieron {omitted} registros con requerimiento vacío. "
            "No quedan registros para guardar."
        )
    return ParsedLoad(headers, rows, dict(counts), files, list(errors.values()), records, omitted)
