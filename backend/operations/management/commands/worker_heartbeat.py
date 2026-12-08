import json

from django.core.management.base import BaseCommand

from operations.health import heartbeat_snapshot


class Command(BaseCommand):
    help = "Sonda de lectura; heartbeat interno cada 15 s, obsoleto a 60 s."

    def add_arguments(self, parser):
        parser.add_argument("--role", choices=["mail", "signals", "jobs"])
        parser.add_argument("--json", action="store_true")

    def handle(self, *args, **options):
        state = heartbeat_snapshot(options["role"])
        self.stdout.write(json.dumps(state, sort_keys=True))
        if not all(value["alive"] for value in state.values()):
            raise SystemExit(1)
