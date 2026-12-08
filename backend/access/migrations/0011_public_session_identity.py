import uuid

from django.db import migrations, models


def assign_public_ids(apps, schema_editor):
    sessions = apps.get_model("access", "LoginSession")
    database = schema_editor.connection.alias
    pending = []
    for session in (
        sessions.objects.using(database).filter(public_id__isnull=True).iterator(chunk_size=500)
    ):
        session.public_id = uuid.uuid4()
        pending.append(session)
        if len(pending) == 500:
            sessions.objects.using(database).bulk_update(pending, ["public_id"], batch_size=500)
            pending = []
    if pending:
        sessions.objects.using(database).bulk_update(pending, ["public_id"], batch_size=500)


class Migration(migrations.Migration):
    dependencies = [("access", "0010_private_profile_contact")]

    operations = [
        migrations.AddField(
            model_name="loginsession",
            name="public_id",
            field=models.UUIDField(editable=False, null=True),
        ),
        migrations.AddField(
            model_name="loginsession",
            name="alias",
            field=models.CharField(blank=True, max_length=80, null=True),
        ),
        migrations.RunPython(assign_public_ids, migrations.RunPython.noop),
        migrations.AlterField(
            model_name="loginsession",
            name="public_id",
            field=models.UUIDField(default=uuid.uuid4, editable=False, unique=True),
        ),
    ]
