"""Add reversible archival metadata without rewriting historical content."""

import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("maestras", "0007_qualityrulesnapshot_draft_quality_snapshot_and_more"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        operation
        for model in ("sourcefile", "version")
        for operation in (
            migrations.AddField(model, "archived_at", models.DateTimeField(null=True)),
            migrations.AddField(
                model,
                "archived_by",
                models.ForeignKey(
                    to=settings.AUTH_USER_MODEL,
                    null=True,
                    related_name="+",
                    on_delete=django.db.models.deletion.PROTECT,
                ),
            ),
            migrations.AddField(
                model, "archive_reason", models.CharField(default="", db_default="", max_length=500)
            ),
        )
    ]
