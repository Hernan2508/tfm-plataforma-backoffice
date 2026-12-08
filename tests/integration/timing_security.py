"""Estudio local de tiempos; no es una certificación anti enumeración.

PG real, CSRF real y hashing por defecto. Limitador sustituido únicamente en
el proceso aislado de medición para obtener muestras sin contaminación por 429.
No introduce padding/sleeps. La muestra HTTP complementaria mantiene límites.
"""

import json
import random
import secrets
import statistics
from time import perf_counter
from unittest.mock import patch
from django.test import TransactionTestCase, Client
from access.models import User, Scope


def distribution(values):
    ordered = sorted(values)
    return {
        "n": len(values),
        "median_ms": round(statistics.median(values), 3),
        "p10_ms": round(ordered[int((len(values) - 1) * 0.1)], 3),
        "p90_ms": round(ordered[int((len(values) - 1) * 0.9)], 3),
    }


def rank_probability(a, b):
    return round(
        sum((x > y) + 0.5 * (x == y) for x in a for y in b) / (len(a) * len(b)), 3
    )


class TimingStudy(TransactionTestCase):
    def test_SEG_ACC_003_CA_ACC_001_balanced_timing_and_smtp_decoupling(self):
        password = secrets.token_urlsafe(32)
        wrong = secrets.token_urlsafe(32)
        scope = Scope.objects.create(name="timing-" + secrets.token_hex(8))
        accounts = {}
        for label, status in (
            ("active", "active"),
            ("inactive", "inactive"),
            ("pending", "pending"),
        ):
            user = User.objects.create_user(
                email=f"timing-{label}-{secrets.token_hex(8)}@acceptance.test",
                password=password if status != "pending" else None,
                display_name="Perfil sintético tiempos",
                scope=scope,
                status=status,
            )
            accounts[label] = user.email
        accounts["missing"] = (
            "timing-missing-" + secrets.token_hex(8) + "@acceptance.test"
        )
        report = {
            "method": "Django Client/PG real, 12 muestras intercaladas por categoría; 1 calentamiento excluido; perf_counter; orden semilla 731; sin padding",
            "limitations": "Sin red ni limitador en esta medición aislada; no prueba resistencia universal; no umbral corporativo aprobado",
            "results": {},
        }
        for route in ("login", "password-reset/request"):
            values = {label: [] for label in accounts}
            responses = []

            def sample(label, measured=True):
                client = Client(enforce_csrf_checks=True)
                client.get("/api/v1/auth/csrf")
                body = {"email": accounts[label]}
                if route == "login":
                    body["password"] = wrong if label == "active" else password
                start = perf_counter()
                response = client.post(
                    "/api/v1/auth/" + route,
                    data=json.dumps(body),
                    content_type="application/json",
                    HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
                )
                elapsed = (perf_counter() - start) * 1000
                self.assertEqual(response.status_code, 403 if route == "login" else 202)
                data = response.json()
                data.pop("correlation_id", None)
                responses.append(data)
                if measured:
                    values[label].append(elapsed)

            with patch("access.api.limit"):
                for label in accounts:
                    sample(label, False)
                order = list(accounts) * 12
                random.Random(731).shuffle(order)
                for label in order:
                    sample(label)
            self.assertTrue(all(data == responses[0] for data in responses))
            report["results"][route] = {
                label: distribution(samples) for label, samples in values.items()
            }
            report["results"][route]["active_gt_missing_probability"] = (
                rank_probability(values["active"], values["missing"])
            )
        # El 202 no ejecuta SMTP. Un mock lento/fallido nunca debe ser invocado
        # por esa petición; se puede observar sin dormir en el hilo de la API.
        client = Client(enforce_csrf_checks=True)
        client.get("/api/v1/auth/csrf")
        with (
            patch("access.api.limit"),
            patch(
                "access.mail.send_mail",
                side_effect=TimeoutError("synthetic slow smtp"),
            ) as smtp,
        ):
            response = client.post(
                "/api/v1/auth/password-reset/request",
                data=json.dumps({"email": accounts["active"]}),
                content_type="application/json",
                HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
            )
            self.assertEqual(response.status_code, 202)
            smtp.assert_not_called()
        report["smtp_api_calls"] = 0
        # Trabajador retenido en una llamada SMTP simulada; no se añade espera
        # artificial al endpoint. El 202 debe completar antes de liberar SMTP.
        from threading import Event, Thread
        from django.db import connections
        from access.mail import process_mail_once

        entered, release = Event(), Event()
        errors = []

        def slow_smtp(*args, **kwargs):
            entered.set()
            release.wait(timeout=5)
            raise TimeoutError("synthetic slow failed SMTP")

        def worker():
            try:
                process_mail_once()
            except Exception:
                errors.append("worker_error")
            finally:
                connections.close_all()

        with patch("access.mail.send_mail", side_effect=slow_smtp) as smtp:
            thread = Thread(target=worker)
            thread.start()
            try:
                self.assertTrue(entered.wait(timeout=5))
                start = perf_counter()
                with patch("access.api.limit"):
                    response = client.post(
                        "/api/v1/auth/password-reset/request",
                        data=json.dumps({"email": accounts["active"]}),
                        content_type="application/json",
                        HTTP_X_CSRFTOKEN=client.cookies["tfm_csrftoken"].value,
                    )
                report["smtp_blocked_202_ms"] = round(
                    (perf_counter() - start) * 1000, 3
                )
                self.assertEqual(response.status_code, 202)
                self.assertTrue(thread.is_alive())
                self.assertEqual(smtp.call_count, 1)
            finally:
                release.set()
                thread.join(timeout=5)
        self.assertFalse(errors)
        print("TIMING_SUMMARY " + json.dumps(report, ensure_ascii=True))
