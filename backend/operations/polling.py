"""Finite idle polling only; durable eligibility, leases and retry clocks remain authoritative."""

import math


class IdleBackoff:
    def __init__(self, poll_seconds=1.0, maximum_seconds=5.0):
        if (
            not all(math.isfinite(value) and value > 0 for value in (poll_seconds, maximum_seconds))
            or not max(0.1, poll_seconds) <= maximum_seconds <= 5.0
        ):
            raise ValueError("Polling requires finite positive base <= maximum <= 5s")
        self.base = max(0.1, poll_seconds)
        self.maximum = max(self.base, maximum_seconds)
        self.reset()

    def reset(self):
        self.delay = self.base

    def idle(self):
        delay = self.delay
        self.delay = min(self.maximum, self.delay * 2)
        return delay
