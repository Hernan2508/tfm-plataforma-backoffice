from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("notifications", "0002_notification_resource_id_alter_notification_kind_and_more")
    ]

    operations = [
        migrations.AlterField(
            model_name="notification",
            name="kind",
            field=models.CharField(
                choices=[
                    ("profile.updated", "profile.updated"),
                    ("profile.photo.updated", "profile.photo.updated"),
                    ("profile.photo.removed", "profile.photo.removed"),
                    ("master.published", "master.published"),
                    ("invitation.requested", "invitation.requested"),
                ],
                max_length=32,
            ),
        ),
    ]
