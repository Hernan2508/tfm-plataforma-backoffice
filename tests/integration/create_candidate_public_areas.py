"""Additional public-area authority in the NEW isolated browser database only."""

import json
import os
import sys

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
import django

django.setup()
from django.conf import settings
from django.db import transaction
from access.authorization import ADMIN_CAPABILITIES
from access.models import Area, Grant, Membership, Scope, User

data = json.load(sys.stdin)
assert settings.DATABASES["default"]["NAME"] == "tfm_browser_qa"
assert settings.DATABASES["default"]["HOST"] == "postgres"
assert settings.ACCESS_MAIL_MODE == "capture" and not settings.ACCESS_MAIL_WORKER
with transaction.atomic():
    actor = User.objects.get(pk=data["actor_id"], status="active")
    issuer = User.objects.get(pk=data["issuer_id"], status="active")
    assert actor.email.endswith("@acceptance.test")
    assert issuer.email.endswith("@acceptance.test")
    assert not Area.objects.filter(code__in=("COM", "STC")).exists()
    for code in ("COM", "STC"):
        scope = Scope.objects.create(name="Browser candidate " + code)
        area = Area.objects.create(code=code, name="Área sintética " + code, scope=scope)
        Membership.objects.create(user=actor, area=area, role="administrator", created_by=issuer)
        for capability in sorted(ADMIN_CAPABILITIES):
            Grant.objects.create(user=actor, scope=scope, capability=capability,
                                 delegable=True, granted_by=issuer,
                                 reason="New isolated browser candidate public request scenario")
print("New isolated browser public areas ready; existing accounts preserved.")
