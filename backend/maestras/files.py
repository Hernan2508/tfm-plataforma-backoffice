"""Bounded, non-executable CSV/XLSX interchange; all cells remain text."""

import csv
import io
import os
import zipfile

from defusedxml import ElementTree
from openpyxl import Workbook, load_workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.xml import LXML

from access.errors import AccessError

from .validation import MAX_CELL, MAX_COLUMNS, MAX_ROWS, active_fields

MAX_FILE_BYTES = 16 * 1024 * 1024
MAX_EXPANDED_BYTES = 128 * 1024 * 1024


def invalid_file():
    return AccessError("validation_error", 400, "Archivo inseguro o estructura no válida.")


def check_xml(stream):
    """Validate entities, relationships and content types with bounded tree retention."""
    parents = []
    for action, element in ElementTree.iterparse(stream, events=("start", "end")):
        if action == "start":
            parents.append(element)
            attributes = element.attrib
            if attributes.get("TargetMode", "").lower() == "external" or any(
                token in str(value).lower()
                for value in attributes.values()
                for token in ("vbaproject", "macroenabled", "activex", "oleobject", "externallink")
            ):
                raise invalid_file()
        else:
            parents.pop()
            element.clear()
            if parents:
                parents[-1].remove(element)


def bounded_rows(rows):
    headers = next(rows, None)
    if headers is None or not 1 <= len(headers) <= MAX_COLUMNS:
        raise invalid_file()
    if any(not isinstance(h, str) or not h.strip() or len(h) > 150 for h in headers):
        raise invalid_file()
    if len(set(headers)) != len(headers):
        raise invalid_file()
    result = []
    for row in rows:
        if len(result) >= MAX_ROWS or len(row) != len(headers):
            raise invalid_file()
        if any(
            value is not None
            and (not isinstance(value, str) or len(value) > MAX_CELL or "\x00" in value)
            for value in row
        ):
            raise invalid_file()
        result.append(list(row))
    return list(headers), result


def read_table(content, file_format, *, expected_metadata=None):
    if not isinstance(content, bytes) or not content or len(content) > MAX_FILE_BYTES:
        raise invalid_file()
    try:
        if file_format == "csv":
            text = content.decode("utf-8-sig")
            return bounded_rows(iter(csv.reader(io.StringIO(text, newline=""), strict=True)))
        if file_format != "xlsx":
            raise invalid_file()
        with zipfile.ZipFile(io.BytesIO(content)) as archive:
            infos = archive.infolist()
            if len(infos) > 1000 or sum(i.file_size for i in infos) > MAX_EXPANDED_BYTES:
                raise invalid_file()
            names = [i.filename for i in infos]
            if len(names) != len(set(names)):
                raise invalid_file()
            for info in infos:
                name = info.filename.lower()
                if (
                    info.flag_bits & 1
                    or ".." in name.split("/")
                    or name.startswith("/")
                    or any(
                        part in name
                        for part in ("vbaproject", "embeddings/", "externallinks/", "activex/")
                    )
                ):
                    raise invalid_file()
                if name.endswith((".xml", ".rels")):
                    with archive.open(info) as stream:
                        check_xml(stream)
        workbook = load_workbook(
            io.BytesIO(content), read_only=True, data_only=False, keep_links=False
        )
        try:
            if "Datos" not in workbook.sheetnames or set(workbook.sheetnames) - {
                "Datos",
                "_metadata",
            }:
                raise invalid_file()
            sheet = workbook["Datos"]
            if (
                sheet.max_row
                and sheet.max_row > MAX_ROWS + 1
                or sheet.max_column
                and sheet.max_column > MAX_COLUMNS
            ):
                raise invalid_file()
            # XML dimension claims are untrusted; stream all physical cells instead.
            sheet.reset_dimensions()
            if expected_metadata is not None and "_metadata" not in workbook.sheetnames:
                raise invalid_file()
            if "_metadata" in workbook.sheetnames:
                details = workbook["_metadata"]
                details.reset_dimensions()
                metadata = {}
                for number, cells in enumerate(details.iter_rows(), start=1):
                    if (
                        number > 20
                        or len(cells) != 2
                        or any(c.data_type in {"f", "e"} for c in cells)
                    ):
                        raise invalid_file()
                    key, value = (str(c.value) for c in cells)
                    if key in metadata or len(key) > 150 or len(value) > MAX_CELL:
                        raise invalid_file()
                    metadata[key] = value
                if expected_metadata is not None and metadata != expected_metadata:
                    raise AccessError(
                        "conflict",
                        409,
                        "La plantilla pertenece a otra maestra, estructura o revisión.",
                    )

            def rows():
                width = None
                for row in sheet.iter_rows():
                    if len(row) > MAX_COLUMNS or any(cell.data_type in {"f", "e"} for cell in row):
                        raise invalid_file()
                    values = [None if cell.value is None else str(cell.value) for cell in row]
                    if width is None:
                        width = len(values)
                    elif len(values) < width:
                        values.extend([None] * (width - len(values)))
                    yield values

            return bounded_rows(iter(rows()))
        finally:
            workbook.close()
    except AccessError:
        raise
    except Exception:
        # Parser details may contain source cell values or private paths.
        raise invalid_file() from None


def write_xlsx(fields, rows, metadata, *, checkpoint=None):
    workbook = Workbook(write_only=True)
    sheet = workbook.create_sheet("Datos")
    selected = active_fields(fields)

    def append(values):
        cells = []
        for value in values:
            cell = WriteOnlyCell(sheet, value="" if value is None else str(value))
            cell.data_type = "s"
            cell.number_format = "@"
            cells.append(cell)
        sheet.append(cells)

    try:
        append(f["source_name"] for f in selected)
        for index, values in enumerate(rows, 1):
            append(values.get(f["id"]) for f in selected)
            if checkpoint and index % 500 == 0:
                checkpoint(index)
        details = workbook.create_sheet("_metadata")
        for key, value in metadata.items():
            cells = [WriteOnlyCell(details, value=str(v)) for v in (key, value)]
            for cell in cells:
                cell.data_type = "s"
            details.append(cells)
        output = io.BytesIO()
        workbook.save(output)
    except BaseException:
        # write-only worksheets use temporary XML files; abort without a partial artifact.
        for worksheet in workbook.worksheets:
            writer = getattr(worksheet, "_writer", None)
            if writer is not None:
                try:
                    if not worksheet.closed:
                        worksheet.close()
                finally:
                    if os.path.exists(writer.out):
                        writer.cleanup()
        workbook.close()
        raise
    # XML normalizes literal carriage returns on parsing. Preserve them as character
    # references, streaming the ZIP entries so a large worksheet is not duplicated.
    preserved = io.BytesIO()
    with zipfile.ZipFile(output) as source, zipfile.ZipFile(preserved, "w") as target:
        for info in source.infolist():
            with source.open(info) as incoming, target.open(info, "w") as outgoing:
                pending = b""
                windows_text_writer = (
                    os.name == "nt" and not LXML and info.filename.startswith("xl/worksheets/")
                )
                while chunk := incoming.read(1024 * 1024):
                    chunk = pending + chunk
                    pending = b""
                    if windows_text_writer:
                        if chunk.endswith(b"\r"):
                            chunk, pending = chunk[:-1], b"\r"
                        # et_xmlfile opens worksheet paths as text on Windows,
                        # translating each original LF to CRLF before ZIP creation.
                        chunk = chunk.replace(b"\r\n", b"\n")
                    outgoing.write(
                        chunk.replace(b"\r", b"&#13;") if info.filename.endswith(".xml") else chunk
                    )
                if pending:
                    outgoing.write(b"&#13;")
    return preserved.getvalue()
