import json

from django.core.management.base import BaseCommand

from operations.health import operational_snapshot


class Command(BaseCommand):
    help = "Estado operativo local, sin identificadores ni secretos; no modifica colas."

    def add_arguments(self, parser):
        parser.add_argument("--json", action="store_true")

    def handle(self, *args, **options):
        state = operational_snapshot()
        self.stdout.write(json.dumps(state, sort_keys=True))
        if state["alerts"]:
            raise SystemExit(1)
