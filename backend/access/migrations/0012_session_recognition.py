from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("access", "0011_public_session_identity")]

    operations = [
        migrations.AddField(
            model_name="loginsession",
            name="browser_family",
            field=models.CharField(blank=True, max_length=24, null=True),
        ),
        migrations.AddField(
            model_name="loginsession",
            name="os_family",
            field=models.CharField(blank=True, max_length=16, null=True),
        ),
        migrations.AddField(
            model_name="loginsession",
            name="device_type",
            field=models.CharField(blank=True, max_length=16, null=True),
        ),
        migrations.AddField(
            model_name="loginsession",
            name="ip_address",
            field=models.GenericIPAddressField(blank=True, null=True),
        ),
    ]
