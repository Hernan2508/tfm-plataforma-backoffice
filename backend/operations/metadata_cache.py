"""Bounded opt-in process metadata cache, unrelated to limiter Redis."""

import copy
import json
import time
from collections import OrderedDict
from threading import Lock

from django.conf import settings

_lock = Lock()
_entries = OrderedDict()


def metadata(context, access_revision, resource_id, revision, loader):
    # The caller must first perform fresh resource authorization. Identity and revision
    # are part of the key; private rows and permission decisions are never cached.
    if not settings.METADATA_CACHE_ENABLED:
        return loader()
    key = (context.actor_id, context.session_epoch, access_revision, resource_id, revision)
    with _lock:
        if key in _entries:
            expiry, cached = _entries[key]
            if expiry > time.monotonic():
                _entries.move_to_end(key)
                return copy.deepcopy(cached)
            del _entries[key]
    value = loader()
    if len(json.dumps(value, ensure_ascii=False).encode()) > 65536:
        return value
    with _lock:
        _entries[key] = (time.monotonic() + 30, copy.deepcopy(value))
        while len(_entries) > 128:
            _entries.popitem(last=False)
    return value
