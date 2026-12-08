"""HTTP transport tests ONLY for the reviewed ephemeral NGINX + own two stubs.

Run existing stdlib unittest in the local stub container, never against a live
application. Tests cannot change real users, queues, databases or mail.
"""

import hashlib
import http.client
import json
import os
import re
import unittest
import uuid
from urllib.parse import urlencode

PROJECT = "tfm-qa-static-proxy-20261022-8f31a6c2"


class StaticProxyTransport(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if os.environ.get("QA_STATIC_PROXY_SCOPE") != PROJECT:
            raise RuntimeError("Requires Root-reviewed own ephemeral synthetic project")

    def request(self, port, path, *, method="GET", body=None, headers=None, host=None):
        host = host or ("localhost:15178" if port == 5173 else "qa-private.test")
        connection = http.client.HTTPConnection("frontend", port, timeout=3)
        try:
            connection.request(
                method, path, body=body, headers={"Host": host, **(headers or {})}
            )
            response = connection.getresponse()
            return response.status, dict(response.getheaders()), response.read()
        finally:
            connection.close()

    def no_store(self, headers):
        self.assertIn("no-store", headers.get("Cache-Control", "").lower())

    def test_static_html_schema_docs_and_api_no_store(self):
        for port in (5173, 5174):
            for path in (
                "/",
                "/login",
                "/password-reset",
                "/create-access",
                "/docs",
                "/__health",
            ):
                with self.subTest(port=port, path=path):
                    status, headers, body = self.request(port, path)
                    self.assertEqual(status, 200)
                    self.assertIn("text/html", headers.get("Content-Type", ""))
                    self.no_store(headers)
                    self.assertIn(b"<html", body.lower())
            for path in ("/api/v1/schema", "/api/v1/docs", "/api/v1/qa/echo"):
                with self.subTest(port=port, path=path):
                    status, headers, _ = self.request(port, path)
                    self.assertEqual(status, 200)
                    self.no_store(headers)

    def test_hashed_asset_immutable_but_asset_404_not_immutable_or_spa(self):
        for port in (5173, 5174):
            _, _, index = self.request(port, "/")
            asset = re.search(rb'(?:src|href)="(/assets/[^" ]+\.js)"', index)
            self.assertIsNotNone(asset)
            status, headers, body = self.request(port, asset[1].decode())
            self.assertEqual(status, 200)
            self.assertIn("immutable", headers.get("Cache-Control", ""))
            self.assertNotIn(b"<!doctype html", body[:100].lower())
            status, headers, _ = self.request(port, "/assets/qa-absent-8f31a6c2.js")
            self.assertEqual(status, 404)
            self.assertNotIn("immutable", headers.get("Cache-Control", "").lower())
            self.assertNotIn("31536000", headers.get("Cache-Control", ""))

    def test_two_listeners_preserve_original_host_cookies_csrf_and_transport_headers(
        self,
    ):
        payload = b'{"synthetic":"qa-only"}'
        for port, role, host, scheme in (
            (5173, "local", "localhost:15178", "http"),
            (5174, "private", "qa-private.test", "https"),
        ):
            origin = scheme + "://" + host
            headers = {
                "Cookie": "tfm_csrftoken=qa-dummy; tfm_sessionid=qa-dummy",
                "X-CSRFToken": "qa-csrf-dummy",
                "Origin": origin,
                "Referer": origin + "/login",
                "X-Forwarded-Host": host,
                "X-Forwarded-Proto": scheme,
                "Content-Type": "application/json",
            }
            status, response_headers, raw = self.request(
                port, "/api/v1/qa/echo", method="POST", body=payload, headers=headers
            )
            self.assertEqual(status, 200)
            value = json.loads(raw)
            self.assertEqual(
                (
                    value["role"],
                    value["host"],
                    value["forwarded_host"],
                    value["forwarded_proto"],
                ),
                (role, host, host, scheme),
            )
            self.assertEqual(
                (value["origin"], value["referer"]), (origin, origin + "/login")
            )
            self.assertTrue(value["csrf_preserved"] and value["cookie_preserved"])
            self.assertEqual(value["body_sha256"], hashlib.sha256(payload).hexdigest())
            self.assertIn("HttpOnly", response_headers["Set-Cookie"])
            self.assertEqual("Secure" in response_headers["Set-Cookie"], port == 5174)
            status, headers, raw = self.request(
                port, "/api/v1/qa/echo", method="POST", body=b"{}"
            )
            self.assertEqual(status, 403)
            self.assertEqual(json.loads(raw)["code"], "csrf_failed")
            self.no_store(headers)

    def test_413_body_reaches_upstream_and_retry_headers_pass_through(self):
        payload = b"x" * (2 * 1024 * 1024 + 17)
        for port, role in ((5173, "local"), (5174, "private")):
            status, headers, raw = self.request(
                port, "/api/v1/qa/reject-413", method="POST", body=payload
            )
            self.assertEqual(status, 413)
            self.assertEqual(headers["X-QA-Upstream"], role)
            self.assertEqual(json.loads(raw)["bytes"], len(payload))
            self.assertEqual(
                json.loads(raw)["body_sha256"], hashlib.sha256(payload).hexdigest()
            )
            self.no_store(headers)
            for path, status_code, retry in (
                ("rate-limit", 429, "9"),
                ("unavailable", 503, "7"),
            ):
                status, headers, _ = self.request(port, "/api/v1/qa/" + path)
                self.assertEqual(status, status_code)
                self.assertEqual(headers["Retry-After"], retry)
                self.no_store(headers)

    def test_post_error_and_disconnection_have_one_upstream_attempt(self):
        for port in (5173, 5174):
            for path, expected in (
                ("/api/v1/qa/unavailable", 503),
                ("/api/v1/qa/drop-after-post", 502),
            ):
                identifier = uuid.uuid4().hex
                status, headers, _ = self.request(
                    port,
                    path,
                    method="POST",
                    body=b"qa-only",
                    headers={"X-QA-Request-ID": identifier},
                )
                self.assertEqual(status, expected)
                self.no_store(headers)  # Includes errors generated by NGINX.
                _, _, raw = self.request(
                    port,
                    "/api/v1/qa/count?"
                    + urlencode({"id": identifier, "method": "POST", "path": path}),
                )
                self.assertEqual(json.loads(raw)["count"], 1)

    def test_sse_first_frame_arrives_before_explicit_release_and_denial_passes(self):
        for port in (5173, 5174):
            identifier = uuid.uuid4().hex
            host = "localhost:15178" if port == 5173 else "qa-private.test"
            stream = http.client.HTTPConnection("frontend", port, timeout=2)
            try:
                stream.request(
                    "GET", "/api/v1/qa/events?id=" + identifier, headers={"Host": host}
                )
                response = stream.getresponse()
                self.assertEqual(response.status, 200)
                self.assertIn("text/event-stream", response.getheader("Content-Type"))
                self.assertIn("no-store", response.getheader("Cache-Control", ""))
                first = response.readline() + response.readline() + response.readline()
                self.assertIn(b'"phase":1', first)
                # The server cannot send phase2 until this separate control
                # call. A buffered first frame times out instead of passing.
                status, _, _ = self.request(
                    port,
                    "/api/v1/qa/stream-release?id=" + identifier,
                    method="POST",
                    body=b"",
                    headers={"X-QA-Control": "ephemeral-only"},
                )
                self.assertEqual(status, 200)
                self.assertIn(b'"phase":2', response.read())
            finally:
                stream.close()
            status, headers, raw = self.request(port, "/api/v1/qa/events?deny=1")
            self.assertEqual(status, 403)
            self.assertEqual(json.loads(raw)["code"], "permission_denied")
            self.no_store(headers)

    def test_no_vite_hmr_or_unknown_host_proxy(self):
        for port in (5173, 5174):
            for path in ("/", "/@vite/client", "/@react-refresh"):
                status, headers, body = self.request(port, path)
                self.assertNotEqual(status, 101)
                self.assertIn("text/html", headers.get("Content-Type", ""))
                self.assertNotIn(b"/@vite/client", body)
                self.assertNotIn(b"react-refresh", body)
                self.assertNotIn(b"import.meta.hot", body)
            with self.assertRaises(http.client.RemoteDisconnected):
                self.request(port, "/api/v1/qa/echo", host="attacker.invalid")


if __name__ == "__main__":
    unittest.main(verbosity=2)
