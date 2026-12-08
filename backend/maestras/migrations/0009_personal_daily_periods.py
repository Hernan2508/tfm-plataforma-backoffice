"""Allow daily Personal periods without rewriting any existing record."""

from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("maestras", "0008_source_version_archival")]

    operations = [
        migrations.AlterField(
            "maestra",
            "kind",
            models.CharField(
                max_length=32,
                choices=[(k, k) for k in ("matriz_unica", "backs_agrupados", "personal")],
            ),
        ),
        *[
            migrations.AlterField(model, "period", models.CharField(max_length=10))
            for model in ("sourcefile", "draft", "version")
        ],
        migrations.AlterField(
            "sourcefile", "original_period", models.CharField(max_length=8, null=True)
        ),
        migrations.AlterField(
            "sourcefile", "period_override", models.CharField(max_length=10, null=True)
        ),
    ]
