"""Synthetic HTTP-only upstream for the Root-reviewed static proxy experiment.

Python stdlib only. No Django, database, Redis, SMTP, accounts or secrets.
All state is bounded process memory and disappears with the own container.
"""

import argparse
import hashlib
import json
import re
import threading
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

COUNTS = Counter()
STREAMS = {}
LOCK = threading.Lock()
ROLE = ""


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 5

    def log_message(self, *_):
        pass  # No request bodies, cookies or general header dumps.

    def reply(self, status, value, headers=None, *, html=False):
        body = value.encode() if html else json.dumps(value).encode()
        self.send_response(status)
        self.send_header(
            "Content-Type", "text/html; charset=utf-8" if html else "application/json"
        )
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-QA-Upstream", ROLE)
        for key, header_value in (headers or {}).items():
            self.send_header(key, header_value)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.handle_request()

    def do_POST(self):
        self.handle_request()

    def handle_request(self):
        url = urlsplit(self.path)
        query = parse_qs(url.query)
        identifier = self.headers.get("X-QA-Request-ID", "none")
        if not re.fullmatch(r"[a-f0-9]{32}|none", identifier):
            return self.reply(400, {"code": "qa_identifier_invalid"})
        with LOCK:
            COUNTS[(self.command, url.path, identifier)] += 1
        length = int(self.headers.get("Content-Length", "0"))
        if length > 3 * 1024 * 1024:
            self.close_connection = True
            return self.reply(413, {"code": "qa_body_limit"})
        body = self.rfile.read(length) if length else b""
        if url.path == "/api/v1/qa/count":
            target = query.get("id", [""])[0]
            method = query.get("method", ["POST"])[0]
            path = query.get("path", [""])[0]
            with LOCK:
                count = COUNTS[(method, path, target)]
            return self.reply(200, {"role": ROLE, "count": count})
        if url.path == "/api/v1/qa/echo":
            cookie = self.headers.get("Cookie")
            csrf = self.headers.get("X-CSRFToken")
            if self.command == "POST" and (
                cookie != "tfm_csrftoken=qa-dummy; tfm_sessionid=qa-dummy"
                or csrf != "qa-csrf-dummy"
            ):
                return self.reply(403, {"code": "csrf_failed"})
            return self.reply(
                200,
                {
                    "role": ROLE,
                    "method": self.command,
                    "host": self.headers.get("Host"),
                    "origin": self.headers.get("Origin"),
                    "referer": self.headers.get("Referer"),
                    "forwarded_host": self.headers.get("X-Forwarded-Host"),
                    "forwarded_proto": self.headers.get("X-Forwarded-Proto"),
                    "csrf_preserved": csrf == "qa-csrf-dummy",
                    "cookie_preserved": cookie
                    == "tfm_csrftoken=qa-dummy; tfm_sessionid=qa-dummy",
                    "bytes": len(body),
                    "body_sha256": hashlib.sha256(body).hexdigest(),
                },
                {
                    "Set-Cookie": "tfm_sessionid=qa-response-dummy; Path=/; HttpOnly; SameSite=Lax"
                    + ("; Secure" if ROLE == "private" else "")
                },
            )
        if url.path == "/api/v1/schema":
            return self.reply(
                200,
                {
                    "openapi": "3.1.0",
                    "info": {"title": "Synthetic QA only", "version": "1"},
                },
            )
        if url.path == "/api/v1/docs":
            return self.reply(
                200, "<!doctype html><title>Synthetic docs only</title>", html=True
            )
        if url.path == "/api/v1/qa/reject-413":
            return self.reply(
                413,
                {
                    "code": "request_too_large",
                    "bytes": len(body),
                    "body_sha256": hashlib.sha256(body).hexdigest(),
                },
            )
        if url.path == "/api/v1/qa/rate-limit":
            return self.reply(429, {"code": "rate_limited"}, {"Retry-After": "9"})
        if url.path == "/api/v1/qa/unavailable":
            return self.reply(
                503, {"code": "service_unavailable"}, {"Retry-After": "7"}
            )
        if url.path == "/api/v1/qa/drop-after-post":
            self.close_connection = True
            return  # Request counted and consumed; deliberately no HTTP reply.
        if url.path == "/api/v1/qa/stream-release":
            target = query.get("id", [""])[0]
            with LOCK:
                event = STREAMS.get(target)
            if (
                self.command != "POST"
                or self.headers.get("X-QA-Control") != "ephemeral-only"
                or event is None
            ):
                return self.reply(400, {"code": "qa_release_invalid"})
            event.set()
            return self.reply(200, {"released": True})
        if url.path == "/api/v1/qa/events":
            if query.get("deny") == ["1"]:
                return self.reply(403, {"code": "permission_denied"})
            key = query.get("id", [""])[0]
            if not re.fullmatch(r"[a-f0-9]{32}", key):
                return self.reply(400, {"code": "qa_stream_id_invalid"})
            event = threading.Event()
            with LOCK:
                if len(STREAMS) >= 8:
                    return self.reply(503, {"code": "qa_stream_capacity"})
                STREAMS[key] = event
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.send_header("X-QA-Upstream", ROLE)
            self.end_headers()
            try:
                self.wfile.write(b'event: notice\ndata: {"phase":1}\n\n')
                self.wfile.flush()
                released = event.wait(5)
                self.wfile.write(
                    b'event: notice\ndata: {"phase":2}\n\n'
                    if released
                    else b"event: timeout\ndata: {}\n\n"
                )
                self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError):
                pass
            finally:
                self.close_connection = True
                with LOCK:
                    STREAMS.pop(key, None)
            return
        return self.reply(404, {"code": "qa_endpoint_not_found"})


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--role", choices=("local", "private"), required=True)
    args = parser.parse_args()
    global ROLE
    ROLE = args.role
    server = ThreadingHTTPServer(("0.0.0.0", 8000), Handler)
    server.daemon_threads = True
    server.serve_forever(poll_interval=0.2)


if __name__ == "__main__":
    main()
