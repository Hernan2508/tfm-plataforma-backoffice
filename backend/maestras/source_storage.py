"""Private immutable originals outside repositories, verified on every read."""

import hashlib
from pathlib import Path
from uuid import UUID, uuid4

from django.conf import settings

from access.errors import AccessError

from .files import MAX_FILE_BYTES


def private_root(*, create=True):
    configured = settings.MAESTRAS_PRIVATE_ROOT
    if not configured:
        raise AccessError("service_unavailable", 503, "Almacenamiento privado no configurado.")
    root = Path(configured).resolve()
    if root.anchor == str(root) or any(
        (parent / ".git").exists() for parent in (root, *root.parents)
    ):
        raise AccessError("service_unavailable", 503, "El almacenamiento debe estar fuera de Git.")
    if create:
        root.mkdir(parents=True, exist_ok=True)
    return root


def store_original(content, file_format):
    if (
        not isinstance(content, bytes)
        or len(content) > MAX_FILE_BYTES
        or file_format not in {"csv", "xlsx"}
    ):
        raise AccessError("validation_error")
    path = private_root() / (str(uuid4()) + "." + file_format)
    created = False
    try:
        with path.open("xb") as handle:
            created = True
            handle.write(content)
        path.chmod(0o400)
    except Exception:
        if created:
            discard_new_original(str(path))
        raise
    return str(path), hashlib.sha256(content).hexdigest()


def discard_new_original(original_path):
    """Compensate only a caller-owned newly written UUID file after registration rollback."""
    path = Path(original_path)
    root = private_root(create=False)
    if path.is_symlink() or path.resolve().parent != root or path.suffix not in {".csv", ".xlsx"}:
        raise RuntimeError("Unexpected private original rollback target")
    if str(UUID(path.stem)) != path.stem:
        raise RuntimeError("Unexpected private original identity")
    if path.exists():
        path.chmod(0o600)
        path.unlink()


def read_original(source):
    root = private_root(create=False)
    path = Path(source.original_path).resolve()
    if path.parent != root or not path.is_file() or path.stat().st_size > MAX_FILE_BYTES:
        raise AccessError("service_unavailable", 503, "Original privado no disponible.")
    content = path.read_bytes()
    if hashlib.sha256(content).hexdigest() != source.sha256:
        raise AccessError("conflict", 409, "La huella del original no coincide.")
    return content
