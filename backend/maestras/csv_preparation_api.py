"""CSV-only multipart preparation; no draft identifier exists for rejected files."""

from access.errors import AccessError
from access.http_helpers import operation_context
from access.validation import identifier

from . import representations as dto
from .csv_preparation_services import prepare_csv
from .files import MAX_FILE_BYTES
from .validation import period_value


def parse_upload(request, *, registration=False):
    try:
        length = int(request.META.get("CONTENT_LENGTH", "0"))
    except ValueError:
        raise AccessError("validation_error") from None
    if length > MAX_FILE_BYTES + 65536:
        raise AccessError("validation_error", 413)
    required = {"expected_revision", "period", "request_id"}
    optional = {"acknowledge_warnings"} if registration else {"draft_id", "expected_draft_revision"}
    if set(request.POST) not in (required, required | optional) or set(request.FILES) != {"file"}:
        raise AccessError("validation_error")
    if (
        any(len(values) != 1 for _, values in request.POST.lists())
        or len(request.FILES.getlist("file")) != 1
    ):
        raise AccessError("validation_error")
    data = {
        "period": period_value(request.POST["period"]),
        "request_id": str(identifier(request.POST["request_id"])),
    }
    for key in ("expected_revision", "expected_draft_revision"):
        if key in request.POST:
            try:
                data[key] = int(request.POST[key])
            except ValueError:
                raise AccessError("validation_error") from None
            if data[key] < 0:
                raise AccessError("validation_error")
    if "draft_id" in request.POST:
        data["draft_id"] = str(identifier(request.POST["draft_id"]))
    if registration:
        acknowledgment = request.POST.get("acknowledge_warnings", "false")
        if acknowledgment not in {"true", "false"}:
            raise AccessError("validation_error")
        data["acknowledge_warnings"] = acknowledgment == "true"
    upload = request.FILES["file"]
    if upload.size > MAX_FILE_BYTES:
        raise AccessError("validation_error", 413)
    if upload.name.rsplit(".", 1)[-1].lower() != "csv":
        raise AccessError("validation_error", 400, "Selecciona un archivo CSV.")
    data["_content"] = upload.read(MAX_FILE_BYTES + 1)
    if registration:
        data["_name"] = upload.name
    return data


def prepare(request, data, master_id):
    result = prepare_csv(operation_context(request), master_id, data, content=data.pop("_content"))
    if result["status"] == "rejected":
        return result, 200
    return {
        **result,
        "draft": dto.draft(result["draft"], detail=True),
        "import": dto.preview(result["import"]),
    }, 201
