"""Read bounded container resource counters; never expose paths or host topology."""

import shutil
from pathlib import Path


def container_memory():
    try:
        with Path("/sys/fs/cgroup/memory.max").open(encoding="ascii") as handle:
            limit = handle.read(33).strip()
        with Path("/sys/fs/cgroup/memory.current").open(encoding="ascii") as handle:
            used = handle.read(33).strip()
        if len(limit) > 32 or len(used) > 32 or not limit.isdecimal() or not used.isdecimal():
            return None, None
        maximum, current = int(limit), int(used)
        if maximum <= 0 or maximum >= 2**63 or current < 0:
            return None, None
        return current, maximum
    except (OSError, ValueError, UnicodeError):
        return None, None


def resource_snapshot():
    from maestras.public import job_storage_root

    free = total = None
    try:
        usage = shutil.disk_usage(job_storage_root(create=False))
        free, total = usage.free, usage.total
    except Exception:
        pass
    used, limit = container_memory()
    return {
        "disk_free_bytes": free,
        "disk_total_bytes": total,
        "memory_used_bytes": used,
        "memory_limit_bytes": limit,
    }
