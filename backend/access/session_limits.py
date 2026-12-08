"""One source for fixed remembered deadlines and ordinary session boundaries."""

from datetime import timedelta

from django.conf import settings


def session_deadlines(session):
    if session.remember_me:
        # Missing persisted expiry fails closed at the start, never slides with policy.
        absolute = session.remember_expires_at or session.started_at
        return absolute, absolute
    return (
        session.activity_at + timedelta(seconds=settings.POLICY["session_idle_seconds"]),
        session.started_at + timedelta(seconds=settings.POLICY["session_absolute_seconds"]),
    )


def remember_expiry(started_at):
    return started_at + timedelta(seconds=settings.POLICY["remember_session_seconds"])
