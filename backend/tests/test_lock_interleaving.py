import uuid
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

from django.db import close_old_connections, connection, transaction
from django.test import TransactionTestCase

from access.authorization import lock_scopes
from access.mail import deliver
from access.models import AuditEvent, LoginSession, Scope, User
from access.tokens import issue_link


class ScopeAccountInterleavingTests(TransactionTestCase):
    """Independent test DB; barriers reproduce FK checks against locked scope."""

    def setUp(self):
        self.scope = Scope.objects.create(name="lock-interleaving-test")
        self.user = User.objects.create_user(
            "lock-test@tfm.test", display_name="Sintético", scope=self.scope, status="active"
        )

    def interleave(self, flow):
        barrier = Barrier(2, timeout=10)

        def run(kind):
            close_old_connections()
            try:
                with transaction.atomic():
                    with connection.cursor() as cursor:
                        cursor.execute("SET LOCAL lock_timeout = '5s'")
                        cursor.execute("SET LOCAL statement_timeout = '8s'")
                    if kind == "administration":
                        lock_scopes([self.scope.pk])
                        barrier.wait()
                        user = User.objects.select_for_update().get(pk=self.user.pk)
                        user.display_name = "Cambio sintético concurrente"
                        user.save(update_fields=["display_name"])
                    else:
                        user = User.objects.select_for_update().get(pk=self.user.pk)
                        barrier.wait()
                        if flow == "login":
                            LoginSession.objects.create(
                                key=uuid.uuid4().hex, user=user, epoch=user.session_epoch
                            )
                        else:
                            token = issue_link(user, "reset")
                            deliver(user, "reset", token)
                        AuditEvent.objects.create(
                            account=user, scope=self.scope, action=flow, outcome="success"
                        )
                return kind, "success"
            except Exception as exc:
                cause = getattr(exc, "__cause__", None)
                return kind, getattr(cause, "sqlstate", None) or type(exc).__name__
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(run, kind) for kind in ("administration", "access")]
            results = dict(future.result(timeout=15) for future in futures)
        self.assertEqual(results, {"administration": "success", "access": "success"})

    def test_administrative_update_interleaved_with_login(self):
        self.interleave("login")

    def test_administrative_update_interleaved_with_reset(self):
        self.interleave("reset")
