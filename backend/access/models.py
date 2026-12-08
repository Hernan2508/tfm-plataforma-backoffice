import uuid

from django.contrib.auth.base_user import AbstractBaseUser, BaseUserManager
from django.db import models
from django.db.models.functions import Length, Lower
from django.db.models.lookups import GreaterThan, LessThanOrEqual

from . import clock


class Scope(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(max_length=100, unique=True)


class UserManager(BaseUserManager):
    def create_user(self, email, password=None, **extra):
        user = self.model(email=email.strip().lower(), **extra)
        user.set_password(password)
        user.save(using=self._db)
        return user


class User(AbstractBaseUser):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    email = models.EmailField(unique=True, max_length=254)
    display_name = models.CharField(max_length=150)
    first_name = models.CharField(max_length=150, blank=True, default="")
    last_name = models.CharField(max_length=150, blank=True, default="")
    age = models.PositiveSmallIntegerField(null=True, blank=True)
    city = models.CharField(max_length=120, null=True, blank=True)
    phone = models.CharField(max_length=32, null=True, blank=True)
    extension = models.CharField(max_length=16, null=True, blank=True)
    job_title = models.CharField(max_length=120, null=True, blank=True)
    status = models.CharField(
        max_length=8, choices=[(x, x) for x in ("pending", "active", "inactive")], default="pending"
    )
    access_revision = models.PositiveIntegerField(default=0)
    archived_at = models.DateTimeField(null=True)
    archived_by = models.ForeignKey("self", null=True, on_delete=models.PROTECT, related_name="+")
    scope = models.ForeignKey(Scope, on_delete=models.PROTECT)
    origin = models.CharField(max_length=32, default="local-synthetic")
    session_epoch = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(default=clock.now)
    updated_at = models.DateTimeField(auto_now=True)
    objects = UserManager()
    USERNAME_FIELD = "email"
    REQUIRED_FIELDS = ["display_name", "scope"]

    @property
    def is_active(self):
        return self.status == "active"

    def save(self, *args, **kwargs):
        self.email = self.email.strip().lower()
        super().save(*args, **kwargs)

    class Meta:
        constraints = [
            models.UniqueConstraint(Lower("email"), name="account_email_case_unique"),
            models.CheckConstraint(
                condition=models.Q(age__isnull=True) | models.Q(age__gte=0, age__lte=120),
                name="account_age_range",
            ),
        ]


class Area(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    code = models.CharField(max_length=32, unique=True)
    name = models.CharField(max_length=100)
    scope = models.OneToOneField(Scope, on_delete=models.PROTECT, related_name="area")


class Membership(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(User, on_delete=models.PROTECT, related_name="area_memberships")
    area = models.ForeignKey(Area, on_delete=models.PROTECT, related_name="memberships")
    role = models.CharField(
        max_length=16,
        null=True,
        blank=True,
        choices=[(role, role) for role in ("viewer", "operator", "supervisor", "administrator")],
    )
    created_by = models.ForeignKey(
        User, on_delete=models.PROTECT, related_name="created_memberships"
    )
    created_at = models.DateTimeField(default=clock.now)
    updated_at = models.DateTimeField(default=clock.now)
    ended_at = models.DateTimeField(null=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["user", "area"],
                condition=models.Q(ended_at__isnull=True),
                name="membership_user_area_active_unique",
            ),
            models.CheckConstraint(
                condition=models.Q(role__isnull=True)
                | models.Q(role__in=["viewer", "operator", "supervisor", "administrator"]),
                name="membership_role_valid",
            ),
        ]


class SupervisorAssignment(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    area = models.ForeignKey(Area, on_delete=models.PROTECT)
    supervisor = models.ForeignKey(
        User, on_delete=models.PROTECT, related_name="supervised_assignments"
    )
    member = models.ForeignKey(
        User, on_delete=models.PROTECT, related_name="supervisor_assignments"
    )
    assigned_by = models.ForeignKey(User, on_delete=models.PROTECT, related_name="+")
    started_at = models.DateTimeField(default=clock.now)
    ended_at = models.DateTimeField(null=True)
    ended_by = models.ForeignKey(User, null=True, on_delete=models.PROTECT, related_name="+")

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["area", "member"],
                condition=models.Q(ended_at__isnull=True),
                name="supervisor_member_area_active_unique",
            ),
            models.CheckConstraint(
                condition=~models.Q(supervisor=models.F("member")), name="supervisor_not_member"
            ),
        ]
        indexes = [
            models.Index(
                fields=["supervisor", "area"],
                condition=models.Q(ended_at__isnull=True),
                name="supervisor_active_area_idx",
            )
        ]


class ProfilePhoto(models.Model):
    # Small normalized avatars only; original uploads never persist.
    user = models.OneToOneField(User, primary_key=True, on_delete=models.CASCADE)
    content = models.BinaryField()
    updated_at = models.DateTimeField(default=clock.now)

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=GreaterThan(Length("content"), models.Value(0))
                & LessThanOrEqual(Length("content"), models.Value(128 * 1024)),
                name="profile_photo_bounded_bytes",
            )
        ]


class Master(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    scope = models.ForeignKey(Scope, on_delete=models.PROTECT)
    name = models.CharField(max_length=150)


class Grant(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(User, on_delete=models.PROTECT, related_name="grants")
    scope = models.ForeignKey(Scope, on_delete=models.PROTECT)
    resource = models.ForeignKey(Master, null=True, on_delete=models.PROTECT)
    capability = models.CharField(max_length=64)
    delegable = models.BooleanField(default=False)
    granted_by = models.ForeignKey(User, on_delete=models.PROTECT, related_name="issued_grants")
    granted_at = models.DateTimeField(default=clock.now)
    revoked_at = models.DateTimeField(null=True)
    revoked_by = models.ForeignKey(
        User, null=True, on_delete=models.PROTECT, related_name="revoked_grants"
    )
    reason = models.CharField(max_length=500)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["user", "scope", "resource", "capability"],
                nulls_distinct=False,
                condition=models.Q(revoked_at__isnull=True),
                name="live_capability_unique",
            )
        ]


class Link(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(User, on_delete=models.PROTECT)
    purpose = models.CharField(max_length=16)
    digest = models.CharField(max_length=64, unique=True)
    expires_at = models.DateTimeField()
    consumed_at = models.DateTimeField(null=True)


class LoginSession(models.Model):
    key = models.CharField(max_length=40, primary_key=True)
    public_id = models.UUIDField(default=uuid.uuid4, unique=True, editable=False)
    alias = models.CharField(max_length=80, null=True, blank=True)
    browser_family = models.CharField(max_length=24, null=True, blank=True)
    os_family = models.CharField(max_length=16, null=True, blank=True)
    device_type = models.CharField(max_length=16, null=True, blank=True)
    ip_address = models.GenericIPAddressField(null=True, blank=True)
    user = models.ForeignKey(User, on_delete=models.PROTECT)
    epoch = models.PositiveIntegerField()
    remember_me = models.BooleanField(default=False)
    remember_expires_at = models.DateTimeField(null=True)
    started_at = models.DateTimeField(default=clock.now)
    activity_at = models.DateTimeField(default=clock.now)
    revoked_at = models.DateTimeField(null=True)


class AuditEvent(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    actor = models.ForeignKey(
        User, null=True, on_delete=models.PROTECT, related_name="actor_events"
    )
    account = models.ForeignKey(
        User, null=True, on_delete=models.PROTECT, related_name="account_events"
    )
    scope = models.ForeignKey(Scope, null=True, on_delete=models.PROTECT)
    action = models.CharField(max_length=80)
    outcome = models.CharField(max_length=32)
    reason = models.CharField(max_length=500, blank=True)
    details = models.JSONField(default=dict)
    occurred_at = models.DateTimeField(default=clock.now)
    correlation_id = models.UUIDField(default=uuid.uuid4)


class MailDelivery(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(User, on_delete=models.PROTECT)
    purpose = models.CharField(max_length=32)
    transport = models.CharField(max_length=8, default="capture")
    status = models.CharField(max_length=16, default="pending")
    error_code = models.CharField(max_length=32, blank=True)
    created_at = models.DateTimeField(default=clock.now)
    attempt_started_at = models.DateTimeField(null=True)
    accepted_at = models.DateTimeField(null=True)
    encrypted_payload = models.BinaryField(default=bytes)
    attempts = models.PositiveIntegerField(default=0)
    next_attempt_at = models.DateTimeField(default=clock.now)
    correlation_id = models.UUIDField(default=uuid.uuid4)
    # Only authenticated ciphertext persists; no plaintext body/token in diagnostics.


class RecoveryRequest(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    encrypted_email = models.BinaryField()
    transport = models.CharField(max_length=8, default="capture")
    actor = models.ForeignKey(User, null=True, on_delete=models.PROTECT)
    correlation_id = models.UUIDField()
    status = models.CharField(max_length=16, default="pending")
    created_at = models.DateTimeField(default=clock.now)
    processed_at = models.DateTimeField(null=True)


# Registered here to preserve the access application migration boundary.
from .access_request_models import (  # noqa: E402, F401
    AccessRequest,
    AccessRequestArea,
    AccessRequestEmailSlot,
    AccessRequestMail,
    AccessRequestVerification,
)
