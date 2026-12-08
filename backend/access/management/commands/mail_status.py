from django.core.management.base import BaseCommand

from access.models import MailDelivery, RecoveryRequest


class Command(BaseCommand):
    help = "Diagnóstico de los últimos 50 envíos sintéticos; no muestra cuerpo ni enlaces."

    def handle(self, *args, **options):
        for status in ("pending", "processed", "failed"):
            self.stdout.write(
                f"recovery_requests {status} {RecoveryRequest.objects.filter(status=status).count()}"
            )
        for item in MailDelivery.objects.order_by("-created_at")[:50]:
            self.stdout.write(f"{item.id} {item.purpose} {item.status} {item.error_code}")
