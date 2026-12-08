"""Upload limits apply before anonymous bodies reach multipart/CSRF parsing."""

from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

from django.test import RequestFactory, SimpleTestCase

from access.contracts import validate_input
from access.errors import AccessError
from maestras.batch_rules import MAX_BATCH_BYTES
from maestras.files import MAX_FILE_BYTES
from maestras.middleware import ImportSizeMiddleware


class ImportLimitTests(SimpleTestCase):
    def test_batch_actual_bytes_rejected_before_json_parser_without_header(self):
        request = SimpleNamespace(body=b" " * (MAX_BATCH_BYTES + 1))
        with patch("access.contracts.json.loads", side_effect=AssertionError("Parser reached")):
            with self.assertRaises(AccessError) as error:
                validate_input(request, {"operationId": "batchMasterDraftRows"})
        self.assertEqual(error.exception.status, 413)

    def test_batch_limit_rejects_before_csrf_or_body_read(self):
        def downstream(request):
            self.fail("Oversized batch reached a body consumer")

        for suffix in ("rows/batch", f"imports/{uuid4()}/rows/batch"):
            request = RequestFactory().post(f"/api/v1/masters/{uuid4()}/drafts/{uuid4()}/" + suffix)
            request.META["CONTENT_LENGTH"] = str(MAX_BATCH_BYTES + 1)
            response = ImportSizeMiddleware(downstream)(request)
            self.assertEqual(response.status_code, 413)
            self.assertFalse(hasattr(request, "_body"))

    def test_oversized_body_is_rejected_before_downstream_or_body_read(self):
        def downstream(request):
            self.fail("Oversized input reached body consumers")

        request = RequestFactory().post(f"/api/v1/masters/{uuid4()}/drafts/{uuid4()}/imports")
        request.META["CONTENT_LENGTH"] = str(MAX_FILE_BYTES + 65537)
        response = ImportSizeMiddleware(downstream)(request)
        self.assertEqual(response.status_code, 413)
        self.assertFalse(hasattr(request, "_body"))
        self.assertIn(b'"code": "validation_error"', response.content)
