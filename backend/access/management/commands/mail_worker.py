import time

from django.core.management.base import BaseCommand, CommandError
from django.db import close_old_connections

from access.mail import process_mail_once
from operations.health import Heartbeat
from operations.polling import IdleBackoff


class Command(BaseCommand):
    help = "Trabajador durable de correo cifrado con transporte persistido. --once drena pendientes actuales y termina; sin opción trabaja continuamente."

    def add_arguments(self, parser):
        parser.add_argument("--once", action="store_true")
        parser.add_argument("--poll-seconds", type=float, default=1.0)
        parser.add_argument("--max-idle-seconds", type=float, default=5.0)

    def handle(self, *args, **options):
        try:
            polling = IdleBackoff(options["poll_seconds"], options["max_idle_seconds"])
        except ValueError as error:
            raise CommandError(str(error)) from None
        try:
            with Heartbeat(["mail"]) as heartbeat:
                while True:
                    heartbeat.beat()
                    close_old_connections()
                    if process_mail_once():
                        polling.reset()
                    else:
                        if options["once"]:
                            break
                        time.sleep(polling.idle())
        except KeyboardInterrupt:
            self.stdout.write("Trabajador detenido; pendientes conservados.")
