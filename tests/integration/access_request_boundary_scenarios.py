"""Prepared QA gaps for contract119; isolated PostgreSQL only, not executed.

Existing run-postgres.ps1 collection; no live services, login, Redis reset or
mail worker. Owner flow tests remain separate evidence and are not inherited.
"""

import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier
from urllib.parse import parse_qs, urlsplit

from access import access_request_services as services
from access import clock
from access.access_request_rules import submission_input, unseal
from access.account_services import create_account
from access.authorization import ADMIN_CAPABILITIES
from access.context import OperationContext
from access.errors import AccessError
from access.mail import deliver
from access.models import (
    AccessRequest,
    AccessRequestMail,
    Area,
    Grant,
    Link,
    LoginSession,
    MailDelivery,
    Membership,
    Scope,
    User,
)
from django.db import (
    DatabaseError,
    IntegrityError,
    close_old_connections,
    connection,
    connections,
    transaction,
)
from django.test import Client, TestCase, TransactionTestCase, override_settings
from notifications.models import Notification, NotificationOutbox


class PublicOptionsUnavailable(TestCase):
    def test_no_configured_areas_fails_closed_503(self):
        self.assertFalse(Area.objects.filter(code__in=["COM", "STC"]).exists())
        response = Client().get("/api/v1/auth/access-request-options")
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["code"], "service_unavailable")
        self.assertNotIn("areas", response.json())


@override_settings(ACCESS_MAIL_MODE="capture", ACCESS_MAIL_WORKER=False)
class AccessRequestBoundary(TransactionTestCase):
    def setUp(self):
        super().setUp()
        self.areas = [
            Area.objects.create(
                code=code,
                name="QA " + code,
                scope=Scope.objects.create(name="QA boundary " + code),
            )
            for code in ("COM", "STC")
        ]
        self.actor = User.objects.create_user(
            email="qa-boundary-admin@acceptance.test",
            password=None,
            display_name="QA administrador sintético",
            scope=self.areas[0].scope,
            status="active",
        )
        for area in self.areas:
            Membership.objects.create(
                user=self.actor, area=area, role="administrator", created_by=self.actor
            )
            for capability in ADMIN_CAPABILITIES:
                Grant.objects.create(
                    user=self.actor,
                    scope=area.scope,
                    capability=capability,
                    delegable=True,
                    granted_by=self.actor,
                    reason="QA explícita",
                )
        raw = {
            "request_id": str(uuid.uuid4()),
            "first_name": "Persona",
            "last_name": "Sintética",
            "email": "qa-boundary-applicant@acceptance.test",
            "area_codes": ["COM", "STC"],
            "reason": "Motivo reservado QA",
        }
        identifier, self.private = submission_input(raw)
        services.submit(identifier, self.private, uuid.uuid4())
        self.item = AccessRequest.objects.get(submission_id=identifier)
        envelope = unseal(
            "mail",
            AccessRequestMail.objects.get(
                verification__request=self.item
            ).encrypted_payload,
        )
        link = next(line for line in envelope["text"].splitlines() if "#token=" in line)
        # Token exists only in this process; never written/attached to evidence.
        services.confirm(parse_qs(urlsplit(link).fragment)["token"][0])
        self.item.refresh_from_db()

    def assignments(self):
        return [{"area_id": str(self.areas[0].pk), "role": "viewer", "permissions": []}]

    def decision(self, approve):
        result = {
            "request_id": str(uuid.uuid4()),
            "expected_revision": self.item.revision,
        }
        if approve:
            result["area_assignments"] = self.assignments()
        return result

    def race(self, actions):
        barrier = Barrier(len(actions), timeout=10)

        def execute(action):
            close_old_connections()
            try:
                barrier.wait()
                try:
                    action()
                    return {"outcome": "success"}
                except AccessError as error:
                    return {
                        "outcome": "denied",
                        "status": error.status,
                        "code": error.code,
                    }
                except DatabaseError:
                    # A raw constraint error at a public service is a failure,
                    # never silently reclassified as an expected conflict.
                    return {"outcome": "unhandled_database_error"}
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(execute, action) for action in actions]
            results = [future.result(timeout=15) for future in futures]
        self.assertEqual(sum(r["outcome"] == "success" for r in results), 1, results)
        loser = next(r for r in results if r["outcome"] != "success")
        self.assertEqual(
            loser, {"outcome": "denied", "status": 409, "code": "conflict"}
        )
        return results

    def context(self):
        return OperationContext(self.actor.pk, self.actor.session_epoch, uuid.uuid4())

    def test_full_area_authority_filters_before_twenty_row_pagination(self):
        visible_ids = set()
        for index in range(21):
            raw = {
                "request_id": str(uuid.uuid4()),
                "first_name": "Visible QA",
                "last_name": str(index),
                "email": f"qa-visible-{index}@acceptance.test",
                "area_codes": ["COM"],
                "reason": "Motivo reservado QA",
            }
            identifier, private = submission_input(raw)
            services.submit(identifier, private, uuid.uuid4())
            item = AccessRequest.objects.get(submission_id=identifier)
            envelope = unseal(
                "mail",
                AccessRequestMail.objects.get(
                    verification__request=item
                ).encrypted_payload,
            )
            link = next(
                line for line in envelope["text"].splitlines() if "#token=" in line
            )
            services.confirm(parse_qs(urlsplit(link).fragment)["token"][0])
            visible_ids.add(str(item.pk))
        Grant.objects.filter(
            user=self.actor, scope=self.areas[1].scope, capability="accounts.read"
        ).update(revoked_at=clock.now())
        client = Client(enforce_csrf_checks=True)
        client.force_login(
            self.actor
        )  # Synthetic isolated test session, no HTTP login claim.
        LoginSession.objects.create(
            key=client.session.session_key,
            user=self.actor,
            epoch=self.actor.session_epoch,
        )
        observed = []
        for page, length in ((1, 20), (2, 1)):
            response = client.get(
                "/api/v1/users/access-requests", {"page": page, "status": "all"}
            )
            self.assertEqual(response.status_code, 200)
            body = response.json()
            self.assertEqual(body["count"], 21)
            self.assertEqual(len(body["results"]), length)
            for row in body["results"]:
                self.assertNotIn("reason", row)
                self.assertNotEqual(row["id"], str(self.item.pk))
                observed.append(row["id"])
        self.assertEqual(len(set(observed)), 21)
        self.assertEqual(set(observed), visible_ids)
        self.assertEqual(
            client.get(f"/api/v1/users/access-requests/{self.item.pk}").status_code, 404
        )

    def test_concurrent_approve_reject_commits_exactly_one_decision(self):
        approve, reject = self.decision(True), self.decision(False)
        self.race(
            [
                lambda: services.decide(
                    self.context(), self.item.pk, approve, approve=True
                ),
                lambda: services.decide(
                    self.context(), self.item.pk, reject, approve=False
                ),
            ]
        )
        self.item.refresh_from_db()
        self.assertEqual(self.item.revision, approve["expected_revision"] + 1)
        accounts = User.objects.filter(email=self.private["email"])
        if self.item.status == "approved":
            self.assertEqual(accounts.count(), 1)
            account = accounts.get()
            self.assertEqual(self.item.approved_user_id, account.pk)
            self.assertEqual(account.status, "pending")
            self.assertEqual(
                Link.objects.filter(user=account, purpose="invitation").count(), 1
            )
            self.assertEqual(MailDelivery.objects.filter(user=account).count(), 1)
        else:
            self.assertEqual(self.item.status, "rejected")
            self.assertFalse(accounts.exists())
            self.assertIsNone(self.item.approved_user_id)

    def test_concurrent_direct_invitation_and_approval_never_duplicate_or_link_existing(
        self,
    ):
        decision = self.decision(True)
        self.race(
            [
                lambda: services.decide(
                    self.context(), self.item.pk, decision, approve=True
                ),
                lambda: create_account(
                    self.context(),
                    email=self.private["email"],
                    first_name=self.private["first_name"],
                    last_name=self.private["last_name"],
                    area_assignments=self.assignments(),
                    delivery=deliver,
                ),
            ]
        )
        account = User.objects.get(email=self.private["email"])
        self.assertEqual(account.status, "pending")
        self.assertEqual(
            Link.objects.filter(user=account, purpose="invitation").count(), 1
        )
        self.assertEqual(MailDelivery.objects.filter(user=account).count(), 1)
        self.assertEqual(Membership.objects.filter(user=account).count(), 1)
        self.assertFalse(Grant.objects.filter(user=account).exists())
        self.item.refresh_from_db()
        if self.item.status == "approved":
            self.assertEqual(self.item.approved_user_id, account.pk)
        else:
            self.assertEqual(self.item.status, "pending_review")
            self.assertIsNone(self.item.approved_user_id)
            self.assertFalse(
                self.item.requested_area_rows.filter(approved=True).exists()
            )

    def test_sql_rejects_incoherent_state_outbox_actor_and_notice_reference(self):
        def sql_update(model, pk, field, value):
            table = connection.ops.quote_name(model._meta.db_table)
            column = connection.ops.quote_name(field)
            key = connection.ops.quote_name(model._meta.pk.column)
            with (
                self.assertRaises(IntegrityError) as raised,
                transaction.atomic(),
                connection.cursor() as cursor,
            ):
                cursor.execute(
                    f"UPDATE {table} SET {column} = %s WHERE {key} = %s", [value, pk]
                )
            self.assertEqual(
                getattr(raised.exception.__cause__, "sqlstate", None), "23514"
            )

        sql_update(AccessRequest, self.item.pk, "status", "approved")
        self.item.refresh_from_db()
        self.assertEqual(self.item.status, "pending_review")
        outbox = NotificationOutbox.objects.get(event_id=self.item.notice_event_id)
        sql_update(NotificationOutbox, outbox.pk, "actor_id", self.actor.pk)
        legacy = NotificationOutbox.objects.create(
            event_id=uuid.uuid4(),
            actor=self.actor,
            kind="profile.updated",
            fingerprint="a" * 64,
            reference={},
            available_at=clock.now() + timedelta(days=1),
        )
        sql_update(NotificationOutbox, legacy.pk, "actor_id", None)
        notice = Notification.objects.create(
            owner=self.actor,
            event_id=uuid.uuid4(),
            kind="access_request.received",
            title="Nueva solicitud de acceso",
            message="Texto estático",
            target_url="/users?tab=access-requests",
            access_request=self.item,
        )
        sql_update(Notification, notice.pk, "access_request_id", None)
        sql_update(Notification, notice.pk, "resource_id", uuid.uuid4())
        legacy_notice = Notification.objects.create(
            owner=self.actor,
            event_id=uuid.uuid4(),
            kind="profile.updated",
            title="Perfil actualizado",
            message="Texto estático",
            target_url="/profile",
        )
        sql_update(Notification, legacy_notice.pk, "access_request_id", self.item.pk)
