"""Operational permission resources and exact preservation of historical grants."""

from maestras.public import operational_permission_resources

from .access_management_rules import grant_key
from .errors import AccessError


def catalog_resources(scope_ids):
    return operational_permission_resources(scope_ids)


def preserved_grants(current, catalog):
    registered = {row["id"] for row in catalog}
    return [
        grant
        for grant in current
        if grant.resource_id is not None and grant.resource_id not in registered
    ]


def validate_catalog_permissions(current, desired, catalog, *, strict):
    preserved = {grant_key(grant) for grant in preserved_grants(current, catalog)}
    pairs = {key[:2] for key in preserved}
    provided = {key for key in desired if key[:2] in pairs}
    if provided != preserved:
        raise AccessError(
            "permission_catalog_changed",
            409,
            "Conserva los permisos históricos exactos y revisa el catálogo vigente.",
        )
    if strict:
        registered = {row["id"] for row in catalog}
        outside = {key for key in desired if key[1] is not None and key[1] not in registered}
        if outside != preserved:
            raise AccessError(
                "permission_catalog_changed",
                409,
                "Selecciona permisos del catálogo operativo vigente.",
            )
