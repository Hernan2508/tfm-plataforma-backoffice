import time

from django.core.management.base import BaseCommand, CommandError
from django.db import close_old_connections

from notifications.outbox import distribute_once
from operations.health import Heartbeat
from operations.observability import OperationalMonitor, measured
from operations.polling import IdleBackoff
from operations.services import process_once


class Command(BaseCommand):
    help = "Distribuye señales y procesa trabajos privados; no carga credencial Gmail."

    def add_arguments(self, parser):
        parser.add_argument("--once", action="store_true")
        parser.add_argument("--poll-seconds", type=float, default=1.0)
        parser.add_argument("--max-idle-seconds", type=float, default=5.0)

    def handle(self, *args, **options):
        try:
            polling = IdleBackoff(options["poll_seconds"], options["max_idle_seconds"])
        except ValueError as error:
            raise CommandError(str(error)) from None
        from django.conf import settings

        if settings.ACCESS_MAIL_WORKER:
            raise CommandError("El worker de plataforma debe arrancar sin credencial de correo.")
        monitor = OperationalMonitor()
        try:
            with Heartbeat(["signals", "jobs"]) as heartbeat:
                while True:
                    close_old_connections()
                    heartbeat.beat()
                    if not options["once"]:
                        monitor.tick()
                    with measured("signals.distribute"):
                        signals = distribute_once()
                    with measured("jobs.process"):
                        jobs = process_once()
                    if signals or jobs:
                        polling.reset()
                        heartbeat.beat(
                            progressed={
                                role
                                for role, completed in (("signals", signals), ("jobs", jobs))
                                if completed
                            }
                        )
                    elif options["once"]:
                        return
                    else:
                        time.sleep(polling.idle())
        except KeyboardInterrupt:
            self.stdout.write("Trabajador detenido; pendientes conservados.")
