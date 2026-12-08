from django.utils import timezone


def now():
    """Tests patch this function; no HTTP/environment clock override exists."""
    return timezone.now()
