"""The local catalogue and reviewed resource grants commit or roll back together."""

from io import StringIO
from unittest.mock import patch

from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase

from access.models import AuditEvent, Grant, Master
from maestras.models import Maestra, ResponsibilityDesignation, SchemaSnapshot
from tests import test_personal_access_seed as seed_fixtures


class PersonalCatalogCommandTests(TestCase):
    def setUp(self):
        seed_fixtures.PersonalAccessSeedTests.setUp(self)
        self.personal.delete()
        self.catalogue = Maestra.objects.create(
            resource=self.matrix,
            scope_id=self.scope.pk,
            kind="matriz_unica",
            responsible=self.actor,
            synthetic=False,
        )
        ResponsibilityDesignation.objects.create(
            master=self.catalogue,
            responsible=self.actor,
            assigned_by=self.actor,
        )

    grant = seed_fixtures.PersonalAccessSeedTests.grant
    plan = seed_fixtures.PersonalAccessSeedTests.plan

    def command(self, **extra):
        output = StringIO()
        call_command(
            "prepare_personal_master",
            scope_id=str(self.scope.pk),
            responsible_id=str(self.actor.pk),
            actor_id=str(self.actor.pk),
            matrix_id=str(self.matrix.pk),
            stdout=output,
            **extra,
        )
        return output.getvalue()

    def test_dry_run_and_exact_replay_preserve_rows_grants_and_audit(self):
        plan = self.plan()["plan_hash"]
        self.assertIn(plan, self.command())
        self.assertFalse(Maestra.objects.filter(kind="personal").exists())
        self.assertEqual(SchemaSnapshot.objects.count(), 0)
        self.command(register=True, grant_plan_sha256=plan)
        personal = Maestra.objects.get(kind="personal")
        self.assertEqual(personal.resource.name, "Maestra Personal")
        self.assertEqual(len(personal.initial_schema.fields), 39)
        self.assertEqual(Grant.objects.filter(resource_id=personal.pk).count(), 7)
        counts = (AuditEvent.objects.count(), SchemaSnapshot.objects.count(), Grant.objects.count())
        self.command(register=True, grant_plan_sha256=plan)
        self.assertEqual(
            counts,
            (AuditEvent.objects.count(), SchemaSnapshot.objects.count(), Grant.objects.count()),
        )
        self.actor.refresh_from_db()
        self.assertEqual((self.actor.access_revision, self.actor.session_epoch), (1, 1))

    def test_grant_audit_failure_rolls_back_catalogue_schema_and_resource(self):
        counts = (Master.objects.count(), AuditEvent.objects.count(), Grant.objects.count())
        with patch("access.resource_services.event", side_effect=RuntimeError("audit failure")):
            with self.assertRaises(RuntimeError):
                self.command(register=True, grant_plan_sha256=self.plan()["plan_hash"])
        self.assertEqual(
            counts, (Master.objects.count(), AuditEvent.objects.count(), Grant.objects.count())
        )
        self.assertFalse(Maestra.objects.filter(kind="personal").exists())
        self.assertEqual(SchemaSnapshot.objects.count(), 0)

    def test_changed_plan_or_responsibility_rejects_before_catalogue_creation(self):
        with self.assertRaises(CommandError):
            self.command(register=True, grant_plan_sha256="0" * 64)
        with self.assertRaises(CommandError):
            self.command(register=True)
        ResponsibilityDesignation.objects.filter(master=self.catalogue).delete()
        with self.assertRaises(CommandError):
            self.command(register=True, grant_plan_sha256=self.plan()["plan_hash"])
        self.assertFalse(Maestra.objects.filter(kind="personal").exists())
        self.assertEqual(SchemaSnapshot.objects.count(), 0)
