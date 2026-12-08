"""Bounded HTTP multipart adaptation, including PUT and duplicate-field rejection."""

import io

from django.core.exceptions import TooManyFieldsSent, TooManyFilesSent
from django.http.multipartparser import MultiPartParserError
from rest_framework.exceptions import ParseError
from rest_framework.parsers import MultiPartParser

from .errors import AccessError
from .profile_photos import MAX_REQUEST_BYTES, MAX_UPLOAD_BYTES


def parse_photo_upload(request):
    if request.content_type != "multipart/form-data":
        raise AccessError("validation_error", 400, "Se requiere multipart con el campo photo.")
    try:
        length = int(request.META.get("CONTENT_LENGTH") or 0)
    except ValueError:
        raise AccessError("validation_error")
    if length > MAX_REQUEST_BYTES:
        raise AccessError("validation_error", 413, "La imagen supera 2 MiB.")
    raw = request.read(MAX_REQUEST_BYTES + 1)
    if len(raw) > MAX_REQUEST_BYTES:
        raise AccessError("validation_error", 413, "La imagen supera 2 MiB.")
    try:
        parsed = MultiPartParser().parse(
            io.BytesIO(raw),
            media_type=request.META.get("CONTENT_TYPE", ""),
            parser_context={"request": request, "encoding": request.encoding or "utf-8"},
        )
    except (ParseError, MultiPartParserError, TooManyFieldsSent, TooManyFilesSent):
        raise AccessError("validation_error", 400, "Revisa el archivo de imagen.")
    if parsed.data or set(parsed.files) != {"photo"} or len(parsed.files.getlist("photo")) != 1:
        raise AccessError("validation_error", 400, "Envía únicamente un archivo photo.")
    uploaded = parsed.files["photo"]
    if uploaded.size > MAX_UPLOAD_BYTES:
        raise AccessError("validation_error", 413, "La imagen supera 2 MiB.")
    return {"content": uploaded.read(MAX_UPLOAD_BYTES + 1)}
