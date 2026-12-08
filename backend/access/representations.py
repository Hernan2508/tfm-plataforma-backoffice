from uuid import UUID

from rest_framework import serializers

from .configuration_queries import configuration, effective_grants
from .models import AuditEvent, Grant, ProfilePhoto, User
from .queries import identity_scopes, visible_memberships, visible_scopes
from .session_limits import session_deadlines


class UserSerializer(serializers.ModelSerializer):
    area_memberships = serializers.SerializerMethodField()
    photo_url = serializers.SerializerMethodField()
    photo_updated_at = serializers.SerializerMethodField()

    def get_area_memberships(self, obj):
        actor = self.context.get("actor")
        if actor is None:
            return []
        if "membership_visible_scopes" not in self.context:
            self.context["membership_visible_scopes"] = set(visible_scopes(actor, "accounts.read"))
        allowed = self.context["membership_visible_scopes"]
        rows = getattr(obj, "visible_area_memberships", None)
        if rows is None:
            rows = visible_memberships(actor).filter(user_id=obj.pk)
        return [
            {
                "area": {"id": str(row.area_id), "code": row.area.code, "name": row.area.name},
                "role": row.role,
            }
            for row in rows
            if actor.pk == obj.pk or row.area.scope_id in allowed
        ]

    def photo_timestamp(self, obj):
        # Lists annotate one scalar subquery; single-object mutation responses use one read.
        if not hasattr(obj, "photo_updated_at"):
            obj.photo_updated_at = (
                ProfilePhoto.objects.filter(user_id=obj.pk)
                .values_list("updated_at", flat=True)
                .first()
            )
        return obj.photo_updated_at

    def get_photo_url(self, obj):
        timestamp = self.photo_timestamp(obj)
        return f"/api/v1/users/{obj.pk}/photo?v={timestamp.timestamp():.6f}" if timestamp else None

    def get_photo_updated_at(self, obj):
        timestamp = self.photo_timestamp(obj)
        return timestamp.isoformat() if timestamp else None

    class Meta:
        model = User
        fields = [
            "id",
            "display_name",
            "first_name",
            "last_name",
            "email",
            "status",
            "archived_at",
            "scope_id",
            "area_memberships",
            "created_at",
            "updated_at",
            "photo_url",
            "photo_updated_at",
        ]


class ProfileSerializer(UserSerializer):
    class Meta(UserSerializer.Meta):
        fields = [
            "id",
            "display_name",
            "first_name",
            "last_name",
            "age",
            "city",
            "phone",
            "extension",
            "job_title",
            "email",
            "photo_url",
            "photo_updated_at",
            "updated_at",
        ]


class GrantSerializer(serializers.ModelSerializer):
    granted_by = serializers.UUIDField(source="granted_by_id")

    class Meta:
        model = Grant
        fields = [
            "id",
            "user_id",
            "scope_id",
            "resource_id",
            "capability",
            "delegable",
            "granted_by",
            "granted_at",
        ]


class AuditSerializer(serializers.ModelSerializer):
    operation_id = serializers.SerializerMethodField()
    actor_display_name = serializers.CharField(read_only=True, allow_null=True)
    account_display_name = serializers.CharField(read_only=True, allow_null=True)

    def get_operation_id(self, obj):
        try:
            return str(UUID(obj.details.get("operation_id")))
        except (ValueError, TypeError, AttributeError):
            return None

    class Meta:
        model = AuditEvent
        fields = [
            "id",
            "actor_id",
            "account_id",
            "actor_display_name",
            "account_display_name",
            "action",
            "outcome",
            "occurred_at",
            "correlation_id",
            "details",
            "operation_id",
        ]


def me(request):
    s = request.access_session
    idle, absolute = session_deadlines(s)
    effective = effective_grants(request.user)
    from .configuration_policy import allowed_users

    issuers = {grant.granted_by_id for grant, _ in effective}
    visible = dict(
        allowed_users(request.user, "accounts.read")
        .filter(pk__in=issuers)
        .values_list("pk", "display_name")
    )
    visible[request.user.pk] = request.user.display_name
    return {
        "user": UserSerializer(request.user, context={"actor": request.user}).data,
        "capabilities": [
            dict(
                GrantSerializer(grant).data,
                effective_scope=scope,
                granted_by=str(grant.granted_by_id) if grant.granted_by_id in visible else None,
                granted_by_display_name=visible.get(grant.granted_by_id),
            )
            for grant, scope in effective
        ],
        "configuration": configuration(request.user, effective),
        "scopes": list(identity_scopes(request.user)),
        "session": {
            "idle_expires_at": idle.isoformat(),
            "absolute_expires_at": absolute.isoformat(),
        },
    }
