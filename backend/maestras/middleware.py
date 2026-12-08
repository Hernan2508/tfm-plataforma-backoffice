"""Reject oversized import bodies before CSRF or multipart parsing reads bytes."""

import re

from access.errors import AccessError, error_response

from .batch_rules import MAX_BATCH_BYTES
from .files import MAX_FILE_BYTES

IMPORT_PATH = re.compile(r"^/api/v1/masters/[^/]+/drafts/[^/]+/imports$")
BATCH_PATH = re.compile(r"^/api/v1/masters/[^/]+/drafts/[^/]+(?:/imports/[^/]+)?/rows/batch$")


class ImportSizeMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        batch = BATCH_PATH.fullmatch(request.path) or re.fullmatch(
            r"/api/v1/masters/[^/]+/conflicts/preview", request.path
        )
        if request.method == "POST" and (
            batch
            or (
                IMPORT_PATH.fullmatch(request.path)
                or request.path == "/api/v1/workloads/pretemporal"
                or re.fullmatch(r"/api/v1/masters/[^/]+/jobs", request.path)
            )
        ):
            try:
                length = int(request.META.get("CONTENT_LENGTH", "0"))
            except ValueError:
                return error_response(request, AccessError("validation_error"))
            if length < 0:
                return error_response(request, AccessError("validation_error"))
            if length > (MAX_BATCH_BYTES if batch else MAX_FILE_BYTES + 65536):
                return error_response(request, AccessError("validation_error", 413))
        return self.get_response(request)
