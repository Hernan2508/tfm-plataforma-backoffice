from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("access", "0009_supervisor_assignment_audit_details")]

    operations = [
        migrations.AddField(
            model_name="user",
            name="phone",
            field=models.CharField(blank=True, max_length=32, null=True),
        ),
        migrations.AddField(
            model_name="user",
            name="extension",
            field=models.CharField(blank=True, max_length=16, null=True),
        ),
        migrations.AddField(
            model_name="user",
            name="job_title",
            field=models.CharField(blank=True, max_length=120, null=True),
        ),
    ]
