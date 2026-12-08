"""Fixture dedicado de persistencia: entrada por stdin, salida sin secretos."""

import json
import os
import sys


def main():
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
    import django

    django.setup()
    from access import models
    from access.models import (
        AuditEvent,
        Grant,
        LoginSession,
        MailDelivery,
        Master,
        Scope,
        User,
    )
    from access.services import validate_new_password
    from django.db import transaction

    data = json.load(sys.stdin)
    if data["action"] == "setup":
        with transaction.atomic():
            scope = Scope.objects.get(name="ambito-a")
            master = Master.objects.filter(scope=scope).first()
            actor = User.objects.filter(
                email="bootstrap@tfm.test", status="active"
            ).first()
            user = User.objects.filter(email=data["email"]).first()
            if user is None:
                candidate = User(
                    email=data["email"],
                    display_name="Fixture persistencia sintética",
                    scope=scope,
                )
                validate_new_password(
                    candidate,
                    {
                        "new_password": data["password"],
                        "new_password_confirm": data["password"],
                    },
                )
                user = User.objects.create_user(
                    data["email"],
                    data["password"],
                    display_name=candidate.display_name,
                    scope=scope,
                    status="active",
                )
                Grant.objects.create(
                    user=user,
                    scope=scope,
                    resource=master,
                    capability="masters.read",
                    granted_by=actor,
                    reason="PA-ACC-001 fixture dedicado",
                )
                AuditEvent.objects.create(
                    actor=actor,
                    account=user,
                    scope=scope,
                    action="fixture.persistence",
                    outcome="success",
                )
            if user.status != "active":
                raise RuntimeError("Fixture existente no activa; se conserva")
            print(json.dumps({"id": str(user.pk)}))
    else:
        user = User.objects.get(email=data["email"])
        recovery = getattr(models, "RecoveryRequest", None)
        queued_recovery = (
            recovery.objects.filter(
                correlation_id=data["correlation_id"], status="pending"
            ).count()
            if recovery and data.get("correlation_id")
            else 0
        )
        print(
            json.dumps(
                {
                    "id": str(user.pk),
                    "status": user.status,
                    "scope_id": str(user.scope_id),
                    "epoch": user.session_epoch,
                    "grants": list(
                        Grant.objects.filter(user=user)
                        .order_by("id")
                        .values(
                            "id",
                            "scope_id",
                            "resource_id",
                            "capability",
                            "delegable",
                            "revoked_at",
                        )
                    ),
                    "events": list(
                        map(
                            str,
                            AuditEvent.objects.filter(account=user).values_list(
                                "id", flat=True
                            ),
                        )
                    ),
                    "revoked_sessions": LoginSession.objects.filter(
                        user=user, revoked_at__isnull=False
                    ).count(),
                    "queued_mail": MailDelivery.objects.filter(
                        user=user, status__in=["pending", "retry"]
                    ).count(),
                    "queued_recovery": queued_recovery,
                },
                default=str,
            )
        )


if __name__ == "__main__":
    main()
