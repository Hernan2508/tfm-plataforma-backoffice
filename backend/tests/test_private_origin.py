"""Private-origin startup guards and cookie/CSRF behavior without a database."""

import os
import runpy
from types import SimpleNamespace
from unittest.mock import Mock, patch

from django.conf import settings
from django.contrib.sessions.middleware import SessionMiddleware
from django.core.exceptions import DisallowedHost, ImproperlyConfigured
from django.http import HttpResponse
from django.middleware.csrf import CsrfViewMiddleware, get_token
from django.test import RequestFactory, SimpleTestCase, override_settings

from config.origin_policy import private_origin_host

HOST = "demo.tail000000.ts.net"
ORIGIN = "https://" + HOST


def csrf_rejection(request, reason=""):
    return HttpResponse(status=403)


class PrivateOriginTests(SimpleTestCase):
    def options(self, **changes):
        return {
            "debug": False,
            "direct_ip": False,
            "allowed_hosts": [HOST, "localhost", "127.0.0.1"],
            "csrf_origins": [ORIGIN],
            **changes,
        }

    def configured_settings(self, **changes):
        environment = {
            "DJANGO_SECRET_KEY": "synthetic-private-origin-test-secret-2026-only",
            **changes,
        }
        with patch.dict(os.environ, environment, clear=True):
            return runpy.run_path(
                str(settings.BASE_DIR / "config/settings.py"),
                run_name="config.private_settings_probe",
            )

    def private_settings(self, **changes):
        return self.configured_settings(
            **{
                "ACCESS_PRIVATE_HTTPS_ORIGIN": ORIGIN,
                "PUBLIC_BASE_URL": ORIGIN,
                "DJANGO_DEBUG": "false",
                "ACCESS_SESSION_DIRECT_IP": "false",
                "DJANGO_ALLOWED_HOSTS": HOST + ",localhost,127.0.0.1",
                "DJANGO_CSRF_TRUSTED_ORIGINS": ORIGIN,
                **changes,
            }
        )

    def test_default_and_explicit_local_settings_remain_usable(self):
        local = self.configured_settings()
        self.assertEqual(local["PUBLIC_BASE_URL"], "http://localhost:15173")
        self.assertEqual(local["ACCESS_PRIVATE_HTTPS_ORIGIN"], "")
        self.assertEqual(local["ALLOWED_HOSTS"], ["localhost", "127.0.0.1", "backend"])
        self.assertFalse(local["SESSION_COOKIE_SECURE"])
        self.assertFalse(local["CSRF_COOKIE_SECURE"])
        explicit = self.configured_settings(
            DJANGO_DEBUG="true",
            PUBLIC_BASE_URL="http://127.0.0.1:15174/",
            DJANGO_CSRF_TRUSTED_ORIGINS="http://127.0.0.1:15174",
        )
        self.assertTrue(explicit["DEBUG"])
        self.assertEqual(explicit["PUBLIC_BASE_URL"], "http://127.0.0.1:15174")
        with self.assertRaises(ImproperlyConfigured):
            self.configured_settings(PUBLIC_BASE_URL=ORIGIN)

    def test_exact_private_profile_has_secure_host_only_cookies_and_no_proxy_trust(self):
        configured = self.private_settings()
        self.assertEqual(configured["PUBLIC_BASE_URL"], ORIGIN)
        self.assertEqual(configured["private_host"], HOST)
        self.assertEqual(set(configured["ALLOWED_HOSTS"]), {HOST, "localhost", "127.0.0.1"})
        self.assertEqual(configured["CSRF_TRUSTED_ORIGINS"], [ORIGIN])
        for key in ("SESSION_COOKIE_SECURE", "CSRF_COOKIE_SECURE", "SESSION_COOKIE_HTTPONLY"):
            self.assertIs(configured[key], True)
        for key in ("SESSION_COOKIE_DOMAIN", "CSRF_COOKIE_DOMAIN", "SECURE_PROXY_SSL_HEADER"):
            self.assertIsNone(configured[key])
        for key in (
            "DEBUG",
            "ACCESS_SESSION_DIRECT_IP",
            "USE_X_FORWARDED_HOST",
            "USE_X_FORWARDED_PORT",
            "SECURE_SSL_REDIRECT",
        ):
            self.assertIs(configured[key], False)
        self.assertEqual(configured["EMAIL_HOST"], "mailpit")
        self.assertEqual(configured["EMAIL_PORT"], 1025)
        self.assertEqual(configured["SESSION_COOKIE_SAMESITE"], "Lax")

    def test_canonical_origin_rejects_aliases_ports_credentials_paths_and_wildcards(self):
        for origin in (
            "http://" + HOST,
            ORIGIN + ":443",
            ORIGIN + ":8443",
            ORIGIN + "/",
            ORIGIN + "/path",
            ORIGIN + "?",
            ORIGIN + "?q=x",
            ORIGIN + "#",
            ORIGIN + "#fragment",
            "https://user@" + HOST,
            "https://user:password@" + HOST,
            "https://*.tail000000.ts.net",
            "https://" + HOST + ".",
            "https://" + HOST.upper(),
            "https://" + HOST + ".evil.test",
            "https://extra." + HOST,
            "https://localhost",
            "https://127.0.0.1",
            "https://[::1]",
            "https://-machine.tailnet.ts.net",
            "https://machine-.tailnet.ts.net",
            "https://machine..ts.net",
            "https://" + "a" * 64 + ".tailnet.ts.net",
            "https://machine." + "a" * 64 + ".ts.net",
            " " + ORIGIN,
            ORIGIN + "\n",
            " ",
            None,
        ):
            with self.subTest(origin=origin), self.assertRaises(ImproperlyConfigured):
                private_origin_host(origin, origin, **self.options())

    def test_private_incomplete_or_contradictory_configuration_fails_closed(self):
        for changes in (
            {"DJANGO_DEBUG": "true"},
            {"ACCESS_SESSION_DIRECT_IP": "true"},
            {"PUBLIC_BASE_URL": "http://localhost:15173"},
            {"PUBLIC_BASE_URL": ORIGIN + "/"},
            {"DJANGO_ALLOWED_HOSTS": "*"},
            {"DJANGO_ALLOWED_HOSTS": HOST},
            {"DJANGO_ALLOWED_HOSTS": HOST + ",localhost,127.0.0.1,backend"},
            {"DJANGO_ALLOWED_HOSTS": ".ts.net,localhost,127.0.0.1"},
            {"DJANGO_ALLOWED_HOSTS": HOST + ",localhost,127.0.0.1," + HOST},
            {"DJANGO_CSRF_TRUSTED_ORIGINS": ""},
            {"DJANGO_CSRF_TRUSTED_ORIGINS": "https://*.ts.net"},
            {"DJANGO_CSRF_TRUSTED_ORIGINS": ORIGIN + ",http://localhost:15173"},
        ):
            with self.subTest(fields=list(changes)), self.assertRaises(ImproperlyConfigured):
                self.private_settings(**changes)

    def test_host_and_forwarded_headers_do_not_expand_the_private_allowlist(self):
        configured = self.private_settings()
        with override_settings(
            ALLOWED_HOSTS=configured["ALLOWED_HOSTS"],
            USE_X_FORWARDED_HOST=False,
            USE_X_FORWARDED_PORT=False,
            SECURE_PROXY_SSL_HEADER=None,
        ):
            factory = RequestFactory()
            request = factory.get(
                "/",
                HTTP_HOST=HOST,
                HTTP_X_FORWARDED_HOST="evil.test",
                HTTP_X_FORWARDED_PROTO="https",
            )
            self.assertEqual(request.get_host(), HOST)
            self.assertFalse(request.is_secure())
            for host in ("evil.test", "other.tail000000.ts.net", "backend"):
                request = factory.get("/", HTTP_HOST=host, HTTP_X_FORWARDED_HOST=HOST)
                with self.subTest(host=host), self.assertRaises(DisallowedHost):
                    request.get_host()

    def test_django_emits_secure_host_only_session_and_csrf_cookies_without_database(self):
        configured = self.private_settings()
        keys = (
            "SESSION_COOKIE_SECURE",
            "CSRF_COOKIE_SECURE",
            "SESSION_COOKIE_DOMAIN",
            "CSRF_COOKIE_DOMAIN",
            "SESSION_COOKIE_HTTPONLY",
            "SESSION_COOKIE_SAMESITE",
            "CSRF_COOKIE_SAMESITE",
        )
        with override_settings(**{key: configured[key] for key in keys}):
            request = RequestFactory().get("/", HTTP_HOST=HOST)
            request.session = SimpleNamespace(
                accessed=True,
                modified=True,
                is_empty=lambda: False,
                get_expire_at_browser_close=lambda: False,
                get_expiry_age=lambda: 300,
                save=Mock(),
                session_key="synthetic-private-session",
            )
            get_token(request)
            response = SessionMiddleware(lambda value: HttpResponse()).process_response(
                request, HttpResponse()
            )
            response = CsrfViewMiddleware(lambda value: HttpResponse()).process_response(
                request, response
            )
            for name in (settings.SESSION_COOKIE_NAME, settings.CSRF_COOKIE_NAME):
                self.assertTrue(response.cookies[name]["secure"])
                self.assertEqual(response.cookies[name]["domain"], "")
                self.assertEqual(response.cookies[name]["samesite"], "Lax")
            self.assertTrue(response.cookies[settings.SESSION_COOKIE_NAME]["httponly"])

    def test_csrf_accepts_only_the_configured_private_cross_scheme_origin_with_token(self):
        configured = self.private_settings()
        with override_settings(
            ALLOWED_HOSTS=configured["ALLOWED_HOSTS"],
            CSRF_TRUSTED_ORIGINS=configured["CSRF_TRUSTED_ORIGINS"],
            CSRF_FAILURE_VIEW="tests.test_private_origin.csrf_rejection",
            SECURE_PROXY_SSL_HEADER=None,
        ):
            for origin in (
                ORIGIN,
                "https://other.tail000000.ts.net",
                "https://evil.test",
                "http://localhost:15173",
            ):
                request = RequestFactory().post(
                    "/synthetic-private-check", HTTP_HOST=HOST, HTTP_ORIGIN=origin
                )
                request.META["HTTP_X_CSRFTOKEN"] = get_token(request)
                request.COOKIES[settings.CSRF_COOKIE_NAME] = request.META["CSRF_COOKIE"]
                response = CsrfViewMiddleware(lambda value: HttpResponse()).process_view(
                    request, lambda value: HttpResponse(), (), {}
                )
                self.assertEqual(response is None, origin == ORIGIN)
            request = RequestFactory().post(
                "/synthetic-private-check", HTTP_HOST=HOST, HTTP_ORIGIN=ORIGIN
            )
            response = CsrfViewMiddleware(lambda value: HttpResponse()).process_view(
                request, lambda value: HttpResponse(), (), {}
            )
            self.assertEqual(response.status_code, 403)
