"""Finite SSE connections with PostgreSQL leases and reserved process capacity."""

import json
import os
import threading
import time
from datetime import timedelta
from uuid import uuid4, uuid5

from django.conf import settings
from django.db import DatabaseError, connection, transaction

from access import clock
from access.errors import AccessError
from access.session_queries import stream_session_current

from .changes import change_snapshot
from .models import InboxState

_guard = threading.Lock()
_active = 0
_boot = uuid4()


class InboxStream:
    def __init__(self, context, session_key, cursor):
        global _active
        if not settings.NOTIFICATIONS_SSE_ENABLED:
            raise AccessError("service_unavailable", 503)
        self.context, self.session_key = context, session_key
        self.initial = change_snapshot(context, cursor)
        self.closed = False
        self.token = uuid4()
        self.admitted = False
        with _guard:
            if _active >= settings.NOTIFICATIONS_SSE_PROCESS_LIMIT:
                raise AccessError("rate_limited", 429, retry=5)
            _active += 1
        try:
            with transaction.atomic():
                with connection.cursor() as sql:
                    sql.execute("SET LOCAL lock_timeout = '1000ms'")
                    sql.execute("SET LOCAL statement_timeout = '2000ms'")
                    sql.execute("SELECT pg_advisory_xact_lock(739214681)")
                state, _ = InboxState.objects.get_or_create(owner_id=context.actor_id)
                state = InboxState.objects.select_for_update().get(owner_id=context.actor_id)
                now = clock.now()
                if state.stream_until and state.stream_until > now:
                    raise AccessError("rate_limited", 429, retry=5)
                if (
                    InboxState.objects.filter(stream_until__gt=now).count()
                    >= settings.NOTIFICATIONS_SSE_GLOBAL_LIMIT
                ):
                    raise AccessError("rate_limited", 429, retry=5)
                state.stream_lease, state.stream_until = self.token, now + timedelta(seconds=25)
                state.stream_process = uuid5(_boot, str(os.getpid()))
                state.save(update_fields=["stream_lease", "stream_until", "stream_process"])
                self.admitted = True
        except Exception as exc:
            with _guard:
                _active -= 1
            if isinstance(exc, DatabaseError):
                raise AccessError("service_unavailable", 503) from None
            raise
        self.iterator = self.frames()

    def __iter__(self):
        return self

    def __next__(self):
        return next(self.iterator)

    def frames(self):
        deadline = time.monotonic() + 20
        current = self.initial
        cursor = current["cursor"]
        try:
            while time.monotonic() < deadline:
                if not stream_session_current(
                    self.session_key, self.context.actor_id, self.context.session_epoch
                ):
                    yield b"event: access.revoked\ndata: {}\n\n"
                    return
                if current["changed"] or current["reset"]:
                    payload = {"cursor": current["cursor"], "reset": current["reset"]}
                    yield (
                        f"id: {current['cursor']}\nevent: inbox.changed\ndata: "
                        + json.dumps(payload)
                        + "\n\n"
                    ).encode()
                else:
                    yield b": heartbeat\n\n"
                time.sleep(min(1.0, max(0.0, deadline - time.monotonic())))
                current = change_snapshot(self.context, cursor)
                cursor = current["cursor"]
        except AccessError:
            # Revocation may race the sleep and the cursor refresh after headers.
            yield b"event: access.revoked\ndata: {}\n\n"
        except DatabaseError:
            # Unknown authority closes conservatively; never expose SQL or private paths.
            return
        finally:
            self.close_lease()

    def close_lease(self):
        global _active
        if self.closed:
            return
        self.closed = True
        try:
            if self.admitted:
                with transaction.atomic():
                    with connection.cursor() as sql:
                        sql.execute("SET LOCAL lock_timeout = '500ms'")
                        sql.execute("SET LOCAL statement_timeout = '1000ms'")
                    InboxState.objects.filter(
                        owner_id=self.context.actor_id, stream_lease=self.token
                    ).update(stream_lease=None, stream_until=None, stream_process=None)
        except DatabaseError:
            pass  # The finite 25-second lease expires without replay or authority extension.
        finally:
            with _guard:
                _active -= 1

    def close(self):
        self.iterator.close()
        self.close_lease()
