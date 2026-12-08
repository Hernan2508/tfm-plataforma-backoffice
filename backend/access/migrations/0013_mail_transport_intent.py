from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("access", "0012_session_recognition")]
    operations = [
        migrations.AddField(
            model_name="maildelivery",
            name="transport",
            field=models.CharField(default="capture", max_length=8),
        ),
        migrations.AddField(
            model_name="recoveryrequest",
            name="transport",
            field=models.CharField(default="capture", max_length=8),
        ),
        migrations.AddField(
            model_name="maildelivery",
            name="attempt_started_at",
            field=models.DateTimeField(null=True),
        ),
        migrations.AddField(
            model_name="maildelivery", name="accepted_at", field=models.DateTimeField(null=True)
        ),
    ]
