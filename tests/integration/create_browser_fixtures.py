"""Ejecutar solo por prepare-browser.ps1: JSON sensible va a archivo ignorado.

Crea datos propios nuevos con nombres únicos; conserva todos los existentes.
No usa bootstrap ni altera cuentas de otros chats. Los fixtures se conservan
para revisión; no hay limpieza automática (ACC-PEN-007).
"""

import base64
import csv
import io
import json
import os
import secrets
import uuid
from datetime import timedelta

from PIL import Image

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
import django

django.setup()
from access import clock
from access.models import (
    Area,
    AuditEvent,
    Grant,
    Master,
    Membership,
    Scope,
    SupervisorAssignment,
    User,
)
from django.db import transaction
from maestras.models import Draft, DraftRow, FieldDependency, Maestra, ResponsibilityDesignation, SchemaSnapshot, Version, VersionRow
from maestras.source_services import register_source
from maestras.source_storage import private_root
from maestras.validation import fields_from_headers
from notifications.models import Notification

run_id = uuid.uuid4().hex
with transaction.atomic():
    scopes = [
        Scope.objects.create(name=f"security-browser-{run_id}-{letter}")
        for letter in ("a", "b")
    ]
    masters = [
        Master.objects.create(
            scope=scope, name=f"Maestra browser sintética {letter} {run_id[:8]}"
        )
        for scope, letter in zip(scopes, ("A", "B"))
    ]
    profiles = {}
    for role in (
        "admin",
        "admin_visual",
        "admin_mail",
        "authorizer",
        "reader",
        "editor",
        "empty",
        "inactive",
        "pending",
        "outsider",
        "master_owner",
        "master_reader",
        "users_multi",
        "management_actor",
        "management_target",
    ):
        password = secrets.token_urlsafe(32)
        scope = scopes[1] if role in ("outsider", "management_actor") else scopes[0]
        user = User.objects.create_user(
            email=f"security-{run_id}-{role}@acceptance.test",
            password=password,
            display_name=f"Perfil browser {role} {run_id[:8]}",
            scope=scope,
            status=role if role in ("inactive", "pending") else "active",
        )
        if role == "pending":
            user.set_unusable_password()
            user.save(update_fields=["password"])
        profiles[role] = {
            "id": str(user.pk),
            "email": user.email,
            "password": password,
            "display_name": user.display_name,
        }
    admin = User.objects.get(pk=profiles["admin"]["id"])
    hidden_scope = Scope.objects.create(name=f"QA restringida {run_id}")
    areas = [
        Area.objects.create(
            scope=scope,
            code=f"QA{index}-{run_id[:24]}",
            name=f"Área QA {name} {run_id[:8]}",
        )
        for index, (scope, name) in enumerate(
            zip((*scopes, hidden_scope), ("Operaciones", "Soporte", "Restringida"))
        )
    ]
    for role, area_index, membership_role in (
        ("users_multi", 0, "administrator"),
        ("users_multi", 1, "viewer"),
        ("reader", 0, "operator"),
        ("reader", 1, None),
        ("reader", 2, "supervisor"),
        ("editor", 0, None),
        ("management_actor", 1, None),
        ("management_target", 0, None),
        ("master_owner", 0, "supervisor"),
        ("master_reader", 0, "viewer"),
    ):
        Membership.objects.create(
            user_id=profiles[role]["id"],
            area=areas[area_index],
            role=membership_role,
            created_by=admin,
        )
    for capability in (
        "accounts.read",
        "accounts.create",
        "accounts.update",
        "accounts.deactivate",
        "accounts.reactivate",
        "accounts.sessions.revoke",
        "capabilities.read",
        "capabilities.grant",
        "capabilities.revoke",
        "audit.read",
    ):
        for admin_role in ("admin", "admin_visual"):
            Grant.objects.create(
                user_id=profiles[admin_role]["id"],
                scope=scopes[0],
                capability=capability,
                delegable=True,
                granted_by=admin,
                reason="Fixture browser sintético explícito",
            )
    for scope in scopes:
        for capability in ("accounts.read", "accounts.create", "accounts.update"):
            Grant.objects.create(
                user_id=profiles["users_multi"]["id"],
                scope=scope,
                capability=capability,
                granted_by=admin,
                reason="QA Usuarios multiacceso, solo cohorte sintética propia",
            )
    directory_search = f"QA Directorio {run_id}"
    for scope in scopes:
        for capability in ("capabilities.read", "audit.read"):
            Grant.objects.create(
                user_id=profiles["users_multi"]["id"],
                scope=scope,
                capability=capability,
                granted_by=admin,
                reason="QA lectura de nombres de áreas, no derivada del rol",
            )
    for index in range(31):
        User.objects.create_user(
            email=f"qa-directory-{run_id}-{index:02}@acceptance.test",
            password=None,
            first_name=directory_search,
            last_name=f"Persona {index:02}",
            display_name=f"{directory_search} Persona {index:02}",
            scope=scopes[0],
            status="active",
        )
    authorizer = User.objects.get(pk=profiles["authorizer"]["id"])
    # Perfil de correo separado: las otras pruebas conservan sus contadores.
    for capability in ("accounts.read", "accounts.create"):
        Grant.objects.create(
            user_id=profiles["admin_mail"]["id"],
            scope=scopes[0],
            capability=capability,
            granted_by=admin,
            reason="Fixture browser sintético de correo",
        )
    for capability in (
        "capabilities.read",
        "capabilities.grant",
        "capabilities.revoke",
    ):
        Grant.objects.create(
            user=authorizer,
            scope=scopes[0],
            capability=capability,
            granted_by=admin,
            reason="Fixture browser sintético explícito",
        )
    for role in ("authorizer", "reader", "editor"):
        for capability in (
            ("masters.read",) if role == "reader" else ("masters.read", "masters.edit")
        ):
            Grant.objects.create(
                user_id=profiles[role]["id"],
                scope=scopes[0],
                resource=masters[0],
                capability=capability,
                delegable=role == "authorizer",
                granted_by=admin,
                reason="Fixture browser sintético explícito",
            )
    AuditEvent.objects.create(
        actor=admin,
        account=admin,
        scope=scopes[0],
        action="security.fixture.browser",
        outcome="success",
    )
    notice_time = clock.now()
    old_pending = Notification.objects.create(
        owner_id=profiles["empty"]["id"],
        event_id=uuid.uuid4(),
        kind="profile.updated",
        title="QA pendiente antiguo",
        message="Aviso sintético anterior al historial leído",
        created_at=notice_time - timedelta(days=2),
    )
    Notification.objects.bulk_create(
        [
            Notification(
                owner_id=profiles["empty"]["id"],
                event_id=uuid.uuid4(),
                kind="profile.updated",
                title=f"QA leído {index:02}",
                message="Aviso sintético de paginación",
                created_at=notice_time - timedelta(minutes=index),
                read_at=notice_time,
            )
            for index in range(65)
        ]
    )
    operational_masters = {}
    master_owner = User.objects.get(pk=profiles["master_owner"]["id"])
    for kind, key_fields, scope in (
        (
            "matriz_unica",
            ("Quiebre", "Motivo", "SubMotivo", "SubNivel", "Estado_Tematico"),
            scopes[0],
        ),
        ("backs_agrupados", ("Back_Office_BA",), scopes[0]),
    ):
        resource = Master.objects.create(scope=scope, name=f"QA {kind} {run_id[:8]}")
        operational = Maestra.objects.create(
            resource=resource,
            scope_id=scope.pk,
            kind=kind,
            synthetic=True,
            responsible=master_owner,
        )
        ResponsibilityDesignation.objects.create(
            master=operational,
            responsible=master_owner,
            assigned_by=admin,
            assigned_at=clock.now(),
        )
        extra_fields = (
            tuple(f"Campo_QA_{index:02}" for index in range(1, 47))
            if kind == "matriz_unica"
            else ()
        )
        required_fields = ("Item",) if kind == "backs_agrupados" else ()
        headers = (*key_fields, "Periodo", "Nota_QA", *required_fields, *extra_fields)
        schema = SchemaSnapshot.objects.create(
            master=operational, fields=fields_from_headers(resource.pk, kind, headers)
        )
        operational.initial_schema = schema
        operational.save(update_fields=["initial_schema"])
        for role in ("master_owner", "master_reader"):
            capabilities = (
                (
                    "masters.read",
                    "masters.edit",
                    "masters.import",
                    "masters.structure",
                    "masters.publish",
                    "masters.export",
                    "masters.delegate",
                )
                if role == "master_owner"
                else ("masters.read",)
            )
            for capability in capabilities:
                Grant.objects.create(
                    user_id=profiles[role]["id"],
                    scope=scope,
                    resource=resource,
                    capability=capability,
                    granted_by=admin,
                    reason="QA operacional explícito, sin fuente real ni permisos implícitos",
                )
        rows = [
            {
                **{field: f"QA {field} A" for field in key_fields},
                "Periodo": "202610",
                "Nota_QA": "Original sintético",
                **({"Item": "001"} if kind == "backs_agrupados" else {}),
            }
        ]
        rows.append({**rows[0], key_fields[0]: f"QA {key_fields[0]} B"})
        rows.extend((dict(rows[0]), dict(rows[0])))
        if kind == "matriz_unica":
            # Real missing-key diagnostic on a hideable key, for reveal/focus by UUID.
            rows[0]["Motivo"] = ""
        sample = io.StringIO(newline="")
        writer = csv.DictWriter(sample, fieldnames=headers)
        writer.writeheader()
        writer.writerows(rows)
        sample_bytes = sample.getvalue().encode("utf-8")
        sample_path = private_root() / f"qa-{run_id}-{kind}-202610.csv"
        sample_path.write_bytes(sample_bytes)
        source = register_source(
            resource.pk, sample_path, "2026-10", actor_id=master_owner.pk
        )
        operational_masters[kind] = {
            "id": str(resource.pk),
            "name": resource.name,
            "scope_id": str(scope.pk),
            "schema_id": str(schema.pk),
            "source_id": str(source.pk),
            "headers": list(headers),
            "csv": base64.b64encode(sample.getvalue().encode("utf-8")).decode("ascii"),
        }
        if kind == "matriz_unica":
            impact_field = next(field for field in schema.fields if field["source_name"] == "Campo_QA_46")
            FieldDependency.objects.bulk_create(
                FieldDependency(
                    master=operational,
                    field_id=impact_field["id"],
                    consumer_code=f"qa-{run_id}-consumidor-{index:02}",
                )
                for index in range(51)
            )
            operational_masters[kind]["registered_impact"] = {
                "field_id": impact_field["id"], "consumer_count": 51,
                "dependency_count": 51, "incompatible_count": 0,
            }
        if kind == "backs_agrupados":
            baseline = Draft.objects.create(
                master=operational, schema=schema, period="2026-08", revision=1, status="published",
                validated_revision=1, validation_summary={"is_valid": True, "row_count": 3, "error_count": 0, "warning_count": 0},
                created_by=master_owner,
            )
            comparison_before = Version.objects.create(
                master=operational, schema=schema, period="2026-08", version_number=1,
                source_draft=baseline, source_revision=1, row_count=3,
                published_by=master_owner, reason="Fixture comparación sintética aislada",
                request_id=uuid.uuid4(), request_fingerprint="0" * 64,
                validation_summary={"is_valid": True, "row_count": 3, "error_count": 0, "warning_count": 0},
            )
            comparison_after = Draft.objects.create(
                master=operational, schema=SchemaSnapshot.objects.create(master=operational, fields=schema.fields), period="2026-09", revision=1,
                validated_revision=1, validation_summary={"is_valid": True, "row_count": 3, "error_count": 0, "warning_count": 0},
                created_by=master_owner,
            )
            field_ids = {field["source_name"]: field["id"] for field in schema.fields}
            for index, (key, left, right) in enumerate((
                ("QA comparación igual", "igual", "igual"),
                ("QA comparación cambia", "antes sintético", "después sintético"),
                ("QA comparación retirada", "retirada", None),
                ("QA comparación nueva", None, "nueva"),
            )):
                for text, model, owner, period in (
                    (left, VersionRow, {"version": comparison_before}, "202608"),
                    (right, DraftRow, {"draft": comparison_after}, "202609"),
                ):
                    if text is not None:
                        model.objects.create(**owner, key_hash=f"{index:064x}", values={
                            field_ids["Back_Office_BA"]: key,
                            field_ids["Periodo"]: period, field_ids["Nota_QA"]: text,
                            field_ids["Item"]: str(index + 1),
                        })
            operational_masters[kind]["comparison"] = {
                "before_id": str(comparison_before.pk), "after_id": str(comparison_after.pk),
                "after_revision": comparison_after.revision,
            }
            paged_sample = io.StringIO(newline="")
            paged_writer = csv.DictWriter(paged_sample, fieldnames=headers)
            paged_writer.writeheader()
            paged_writer.writerows(
                {
                    "Back_Office_BA": f"QA fuente paginada {index:03}",
                    "Periodo": "202512",
                    "Nota_QA": "Original sintético de consulta, no importar",
                    "Item": str(index + 1),
                }
                for index in range(55)
            )
            paged_path = private_root() / f"qa-{run_id}-consulta-paginada-202512.csv"
            paged_path.write_bytes(paged_sample.getvalue().encode("utf-8"))
            paged_source = register_source(
                resource.pk, paged_path, "2025-12", actor_id=master_owner.pk
            )
            operational_masters[kind]["paged_source"] = {
                "id": str(paged_source.pk),
                "name": paged_path.name,
                "period": "2025-12",
                "row_count": 55,
            }
    # Solo la cohorte visual propia: 17 acciones en cuatro módulos y dos
    # recursos distintos para comprobar que no se fusionan alcances diferentes.
    for capability in (
        "masters.read",
        "masters.edit",
        "masters.import",
        "masters.structure",
        "masters.publish",
        "masters.export",
        "masters.delegate",
    ):
        kind = "backs_agrupados" if capability == "masters.edit" else "matriz_unica"
        Grant.objects.create(
            user_id=profiles["admin_visual"]["id"],
            scope=scopes[0],
            resource_id=operational_masters[kind]["id"],
            capability=capability,
            granted_by=admin,
            reason="QA visual sintético de cuatro módulos, sin concesiones reales",
        )
    management_actor = User.objects.get(pk=profiles["management_actor"]["id"])
    management_target = User.objects.get(pk=profiles["management_target"]["id"])
    responsibility_resource = Master.objects.create(
        scope=scopes[1], name=f"QA Responsabilidad real de cohorte {run_id[:8]}"
    )
    responsibility_master = Maestra.objects.create(
        resource=responsibility_resource,
        scope_id=scopes[1].pk,
        kind="backs_agrupados",
        synthetic=True,
        responsible=management_actor,
    )
    responsibility_schema = SchemaSnapshot.objects.create(
        master=responsibility_master,
        fields=fields_from_headers(
            responsibility_resource.pk,
            "backs_agrupados",
            ("Back_Office_BA", "Periodo", "Nota_QA", "Item"),
        ),
    )
    responsibility_master.initial_schema = responsibility_schema
    responsibility_master.save(update_fields=["initial_schema"])
    Grant.objects.create(
        user=management_actor,
        scope=scopes[1],
        resource=responsibility_resource,
        capability="masters.read",
        granted_by=admin,
        reason="Lectura QA explícita de responsabilidad sintética real",
    )
    management_resources = (
        operational_masters["matriz_unica"]["id"],
        str(masters[1].pk),
    )
    # Autoridad de QA explícita en sus dos ámbitos: ninguna etiqueta de rol
    # se transforma en concesiones de permisos dentro del fixture.
    for scope, resource_id in zip(scopes, management_resources):
        for capability in (
            "accounts.read",
            "accounts.create",
            "accounts.update",
            "accounts.deactivate",
            "accounts.reactivate",
            "accounts.sessions.revoke",
            "capabilities.read",
            "capabilities.grant",
            "capabilities.revoke",
            "audit.read",
            "masters.read",
            "masters.edit",
            "masters.import",
            "masters.structure",
            "masters.publish",
            "masters.export",
            "masters.delegate",
        ):
            Grant.objects.create(
                user=management_actor,
                scope=scope,
                resource_id=resource_id if capability.startswith("masters.") else None,
                capability=capability,
                delegable=True,
                granted_by=admin,
                reason="Autoridad QA explícita para cierre de gestión de acceso",
            )
    Grant.objects.create(
        user=management_target,
        scope=scopes[0],
        resource_id=management_resources[0],
        capability="masters.read",
        granted_by=management_actor,
        reason="Permiso inicial QA explícito para comprobar retirada e historial",
    )
    # Nuevo cierre por roles: cuentas propias, sin reinterpretar perfiles anteriores.
    team_profiles = {}
    configuration_capabilities = (
        "accounts.read",
        "accounts.create",
        "accounts.update",
        "accounts.deactivate",
        "accounts.reactivate",
        "accounts.sessions.revoke",
        "capabilities.read",
        "capabilities.grant",
        "capabilities.revoke",
        "audit.read",
    )
    for key, role, scope_index in (
        ("admin", "administrator", 0),
        ("supervisor", "supervisor", 0),
        ("viewer", "viewer", 0),
        ("operator", "operator", 0),
        ("unassigned", "viewer", 0),
        ("outsider", "viewer", 1),
    ):
        password = secrets.token_urlsafe(32)
        user = User.objects.create_user(
            email=f"qa-team-{run_id}-{key}@acceptance.test",
            password=password,
            first_name=f"QA Equipo {run_id}",
            last_name=key,
            display_name=f"QA Equipo {run_id} {key}",
            scope=scopes[scope_index],
            status="active",
        )
        Membership.objects.create(
            user=user, area=areas[scope_index], role=role, created_by=admin
        )
        team_profiles[key] = {
            "id": str(user.pk),
            "email": user.email,
            "password": password,
            "display_name": user.display_name,
        }
        capabilities = (
            configuration_capabilities
            if role == "administrator"
            else tuple(
                cap
                for cap in configuration_capabilities
                if cap not in ("accounts.create", "audit.read")
            )
            if role == "supervisor"
            else ()
        )
        for capability in capabilities:
            Grant.objects.create(
                user=user,
                scope=scopes[scope_index],
                capability=capability,
                delegable=True,
                granted_by=admin,
                reason="Autoridad explícita QA por rol, cohorte propia",
            )
        for capability in (
            (
                "masters.read",
                "masters.edit",
                "masters.import",
                "masters.export",
                "masters.delegate",
            )
            if role == "administrator"
            else ("masters.read", "masters.edit", "masters.import")
            if role == "operator"
            else ("masters.read", "masters.edit")
        ):
            if capability == "masters.edit" and role == "viewer":
                continue
            Grant.objects.create(
                user=user,
                scope=scopes[scope_index],
                resource_id=management_resources[scope_index],
                capability=capability,
                delegable=role in ("administrator", "supervisor"),
                granted_by=admin,
                reason="Maestras independiente de Configuración, QA sintético",
            )
    for key in ("viewer", "operator"):
        SupervisorAssignment.objects.create(
            area=areas[0],
            supervisor_id=team_profiles["supervisor"]["id"],
            member_id=team_profiles[key]["id"],
            assigned_by_id=team_profiles["admin"]["id"],
        )
    # Three unread synthetic dates for the combined UI case, without a third login.
    AuditEvent.objects.create(
        actor_id=team_profiles["admin"]["id"],
        account_id=team_profiles["admin"]["id"], scope=scopes[0],
        action="security.fixture.browser", outcome="success",
    )
    notification_groups_qa = []
    for days, label in ((0, "Hoy"), (1, "Ayer"), (3, "Anteriores")):
        notice = Notification.objects.create(
            owner_id=team_profiles["admin"]["id"], event_id=uuid.uuid4(),
            kind="profile.updated", title=f"QA fecha {label}",
            message="Aviso sintético de agrupación temporal, no lectura automática",
            created_at=clock.now() - timedelta(days=days),
        )
        notification_groups_qa.append({"id": str(notice.pk), "label": label})
avatars = {}
for kind, size, color in (("PNG", (100, 60), "green"), ("JPEG", (400, 300), "blue")):
    output = io.BytesIO()
    Image.new("RGB", size, color).save(output, format=kind)
    avatars[kind.lower()] = base64.b64encode(output.getvalue()).decode("ascii")

print(
    json.dumps(
        {
            "run_id": run_id,
            "scopes": [str(s.pk) for s in scopes],
            "masters": [str(m.pk) for m in masters],
            "profiles": profiles,
            "team_profiles": team_profiles,
            "notification_groups_qa": notification_groups_qa,
            "responsibility_qa": {
                "owner_id": profiles["master_owner"]["id"],
                "candidate_id": profiles["master_reader"]["id"],
                "candidate_name": profiles["master_reader"]["display_name"],
                "outsider_name": profiles["outsider"]["display_name"],
                "candidate_grant_ids": [
                    str(pk)
                    for pk in Grant.objects.filter(
                        user_id=profiles["master_reader"]["id"], revoked_at__isnull=True
                    ).values_list("pk", flat=True)
                ],
            },
            "avatars": avatars,
            "old_pending_notice": str(old_pending.pk),
            "operational_masters": operational_masters,
            "directory_search": directory_search,
            "areas": [
                {"id": str(area.pk), "code": area.code, "name": area.name}
                for area in areas
            ],
            "access_management": {
                "actor_id": profiles["management_actor"]["id"],
                "target_id": profiles["management_target"]["id"],
                "initial_resource_id": management_resources[0],
                "destination_resource_id": management_resources[1],
                "destination_resource_name": masters[1].name,
                "responsibility_resource_id": str(responsibility_resource.pk),
                "responsibility_resource_name": responsibility_resource.name,
            },
        }
    )
)
