"""Inspección acotada de puertos/red y RCPT SMTP en aceptación separado.

INC001_INSPECT_ACCEPTANCE=1 habilita Docker. No inspecciona env completos,
no altera servicios, no envía DATA SMTP y no elimina mensajes/volúmenes.
"""

import json
import os
import subprocess
import unittest


@unittest.skipUnless(
    os.environ.get("INC001_INSPECT_ACCEPTANCE") == "1",
    "Inspección Docker de aceptación no solicitada",
)
class RuntimeIsolation(unittest.TestCase):
    def docker(self, *args, source=None):
        result = subprocess.run(
            ["docker", *args], input=source, text=True, capture_output=True, timeout=20
        )
        self.assertEqual(
            result.returncode, 0, "Docker no completó la inspección acotada"
        )
        return result.stdout.strip()

    def test_PA_ACC_001_CA_ACC_012_VT_ARQ_001_ports_localhost_only(self):
        prefix = "tfm-inc001-acceptance-"
        for service in ("postgres", "redis", "backend", "frontend", "mailpit"):
            with self.subTest(service=service):
                ports = json.loads(
                    self.docker(
                        "inspect",
                        "--format",
                        "{{json .NetworkSettings.Ports}}",
                        prefix + service + "-1",
                    )
                )
                published = [
                    binding
                    for bindings in (ports or {}).values()
                    if bindings
                    for binding in bindings
                ]
                if service in ("postgres", "redis", "backend"):
                    self.assertEqual(published, [])
                else:
                    self.assertTrue(published)
                    self.assertTrue(
                        all(binding["HostIp"] == "127.0.0.1" for binding in published)
                    )
        self.assertEqual(
            self.docker(
                "network",
                "inspect",
                "--format",
                "{{.Internal}}",
                "tfm-inc001-acceptance_local",
            ),
            "true",
        )

    def test_PA_ACC_001_CA_ACC_012_VT_ARQ_001_smtp_rejects_non_test_recipient(self):
        # Se comprueba RCPT sin transmitir un mensaje ni salir de Mailpit.
        source = """import json, smtplib
with smtplib.SMTP('mailpit', 1025, timeout=5) as client:
 client.ehlo()
 client.mail('security@acceptance.test')
 allowed, _ = client.rcpt('security@acceptance.test')
 denied, _ = client.rcpt('security@example.invalid')
 client.rset()
 print(json.dumps({'allowed': allowed, 'denied': denied}))
"""
        result = json.loads(
            self.docker(
                "exec",
                "--interactive",
                "tfm-inc001-acceptance-backend-1",
                "python",
                "-",
                source=source,
            )
        )
        self.assertEqual(result["allowed"], 250)
        self.assertGreaterEqual(result["denied"], 500)
