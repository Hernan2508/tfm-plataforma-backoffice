import os
from pathlib import Path
from urllib.parse import urlparse

from django.core.exceptions import ImproperlyConfigured

from access.policy import load_policy

from .mail_policy import mail_configuration
from .origin_policy import private_origin_host

# Paths, local policy and runtime identity.

BASE_DIR = Path(__file__).resolve().parent.parent
SECRET_KEY = os.environ.get("DJANGO_SECRET_KEY", "")
if len(SECRET_KEY) < 32:
    raise ImproperlyConfigured("DJANGO_SECRET_KEY debe contener al menos 32 caracteres")
DEBUG = os.environ.get("DJANGO_DEBUG", "false").lower() == "true"
ALLOWED_HOSTS = os.environ.get("DJANGO_ALLOWED_HOSTS", "localhost,127.0.0.1,backend").split(",")
POLICY = load_policy(
    os.environ.get(
        "ACCESS_POLICY_PATH", str(BASE_DIR.parent / "contracts/local-access-policy.json")
    )
)
OPENAPI_PATH = os.environ.get(
    "OPENAPI_PATH", str(BASE_DIR.parent / "contracts/access.openapi.json")
)

# Django application and HTTP middleware.
INSTALLED_APPS = [
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "rest_framework",
    "access",
    "notifications",
    "operations",
    "maestras",
    "workloads",
]
MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "access.middleware.CorrelationMiddleware",
    "maestras.middleware.ImportSizeMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
]
ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"

# PostgreSQL persistence and independent backend test database.
DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": os.environ.get("DATABASE_NAME", "tfm_local"),
        "USER": os.environ.get("DATABASE_USER", "tfm_local"),
        "PASSWORD": os.environ.get("POSTGRES_PASSWORD", ""),
        "HOST": os.environ.get("DATABASE_HOST", "postgres"),
        "PORT": os.environ.get("DATABASE_PORT", "5432"),
        "CONN_MAX_AGE": 0,
        "TEST": {"NAME": os.environ.get("DATABASE_TEST_NAME", "test_tfm_backend_inc001")},
    }
}

# Account identity, supported hashing and password validation.
AUTH_USER_MODEL = "access.User"
AUTHENTICATION_BACKENDS = ["django.contrib.auth.backends.ModelBackend"]
AUTH_PASSWORD_VALIDATORS = [
    {
        "NAME": "django.contrib.auth.password_validation.MinimumLengthValidator",
        "OPTIONS": {"min_length": POLICY["password_min_length"]},
    },
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {
        "NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator",
        "OPTIONS": {"user_attributes": ["email", "display_name"]},
    },
]
PASSWORD_HASHERS = ["django.contrib.auth.hashers.PBKDF2PasswordHasher"]

# DRF supplies representations; explicit HTTP adapters enforce authentication.
REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": [],
    "DEFAULT_PERMISSION_CLASSES": [],
    "UNAUTHENTICATED_USER": None,
}

# Server sessions, CSRF and the permitted local frontend origin.
SESSION_COOKIE_NAME = "tfm_sessionid"
CSRF_COOKIE_NAME = "tfm_csrftoken"
SESSION_COOKIE_HTTPONLY = True
SESSION_COOKIE_SAMESITE = "Lax"
CSRF_COOKIE_SAMESITE = "Lax"
SESSION_SAVE_EVERY_REQUEST = False
# Recognition only: enable solely for a verified direct connection, never a proxy peer.
ACCESS_SESSION_DIRECT_IP = os.environ.get("ACCESS_SESSION_DIRECT_IP", "false").lower() == "true"
SESSION_COOKIE_AGE = POLICY["session_absolute_seconds"]
CSRF_TRUSTED_ORIGINS = [
    x for x in os.environ.get("DJANGO_CSRF_TRUSTED_ORIGINS", "").split(",") if x
]
ACCESS_PRIVATE_HTTPS_ORIGIN = os.environ.get("ACCESS_PRIVATE_HTTPS_ORIGIN", "")
configured_public_base_url = os.environ.get("PUBLIC_BASE_URL", "http://localhost:15173")
private_host = private_origin_host(
    ACCESS_PRIVATE_HTTPS_ORIGIN,
    configured_public_base_url,
    debug=DEBUG,
    direct_ip=ACCESS_SESSION_DIRECT_IP,
    allowed_hosts=ALLOWED_HOSTS,
    csrf_origins=CSRF_TRUSTED_ORIGINS,
)
PUBLIC_BASE_URL = configured_public_base_url.rstrip("/")
base_url = urlparse(PUBLIC_BASE_URL)
if private_host is None and (
    base_url.scheme not in ("http", "https")
    or base_url.hostname not in ("localhost", "127.0.0.1")
    or base_url.username
    or base_url.query
    or base_url.fragment
):
    raise ImproperlyConfigured("PUBLIC_BASE_URL debe ser un origen localhost explícito")
SESSION_COOKIE_SECURE = CSRF_COOKIE_SECURE = base_url.scheme == "https"
SESSION_COOKIE_DOMAIN = CSRF_COOKIE_DOMAIN = None
USE_X_FORWARDED_HOST = USE_X_FORWARDED_PORT = False
SECURE_PROXY_SSL_HEADER = None
SECURE_SSL_REDIRECT = False
CSRF_FAILURE_VIEW = "access.errors.csrf_failure"

# Local abuse limiter.
REDIS_URL = os.environ.get("REDIS_URL", "redis://redis:6379/0")
RATE_LIMIT_NAMESPACE = os.environ.get("RATE_LIMIT_NAMESPACE", "tfm:access")

# Synthetic SMTP capture only; no external relay or implicit provider.
EMAIL_BACKEND = "django.core.mail.backends.smtp.EmailBackend"
EMAIL_HOST = os.environ.get("EMAIL_HOST", "mailpit")
EMAIL_PORT = int(os.environ.get("EMAIL_PORT", "1025"))
if (
    EMAIL_HOST != "mailpit"
    or EMAIL_PORT != 1025
    or any(
        os.environ.get(k, "false").lower() != "false" for k in ("EMAIL_USE_TLS", "EMAIL_USE_SSL")
    )
):
    raise ImproperlyConfigured("SMTP permitido exclusivamente mailpit:1025 sin relé")
EMAIL_USE_TLS = EMAIL_USE_SSL = False
EMAIL_TIMEOUT = 5
DEFAULT_FROM_EMAIL = os.environ.get("DEFAULT_FROM_EMAIL", "no-reply@tfm.test")
if not DEFAULT_FROM_EMAIL.endswith(".test"):
    raise ImproperlyConfigured("Remitente sintético requerido")

(
    ACCESS_MAIL_MODE,
    ACCESS_MAIL_WORKER,
    ACCESS_MAIL_LINK_ORIGIN,
    ACCESS_GMAIL_SENDER,
    GMAIL_APP_PASSWORD_FILE,
    GMAIL_APP_PASSWORD,
) = mail_configuration(os.environ)

# Locale and model defaults.
LANGUAGE_CODE = "es"
TIME_ZONE = "UTC"
USE_TZ = True
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
APPEND_SLASH = False

# Private import originals; integration supplies a persistent directory outside Git.
MAESTRAS_PRIVATE_ROOT = os.environ.get("MAESTRAS_PRIVATE_ROOT", "")
MAESTRAS_SOURCE_ROOT = os.environ.get("MAESTRAS_SOURCE_ROOT", "")
# Import adapters reject byte limits before FILES parsing; large payloads spool to private TEMP.
FILE_UPLOAD_MAX_MEMORY_SIZE = 2 * 1024 * 1024
DATA_UPLOAD_MAX_MEMORY_SIZE = 17 * 1024 * 1024
DATA_UPLOAD_MAX_NUMBER_FIELDS = 110
DATA_UPLOAD_MAX_NUMBER_FILES = 1

# Bounded optional SSE: integration enables only with reserved gthread capacity.
NOTIFICATIONS_SSE_ENABLED = os.environ.get("NOTIFICATIONS_SSE_ENABLED", "false").lower() == "true"
NOTIFICATIONS_SSE_PROCESS_LIMIT = int(os.environ.get("NOTIFICATIONS_SSE_PROCESS_LIMIT", "2"))
NOTIFICATIONS_SSE_GLOBAL_LIMIT = int(os.environ.get("NOTIFICATIONS_SSE_GLOBAL_LIMIT", "4"))
if not 1 <= NOTIFICATIONS_SSE_PROCESS_LIMIT <= 8 or not 1 <= NOTIFICATIONS_SSE_GLOBAL_LIMIT <= 32:
    raise ImproperlyConfigured("Invalid finite SSE capacity")
JOB_ARTIFACT_TTL_SECONDS = int(os.environ.get("JOB_ARTIFACT_TTL_SECONDS", "3600"))
if not 60 <= JOB_ARTIFACT_TTL_SECONDS <= 86400:
    raise ImproperlyConfigured("Invalid technical artifact lifetime")

METADATA_CACHE_ENABLED = os.environ.get("METADATA_CACHE_ENABLED", "false").lower() == "true"

# Admission is finite and never removes historical records to make room.
JOBS_PENDING_PER_OWNER = 4
JOBS_PENDING_GLOBAL = 32
JOBS_PENDING_BYTES_PER_OWNER = 64 * 1024 * 1024
JOBS_STORAGE_BYTES = 1024 * 1024 * 1024
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "handlers": {
        "operations_console": {"class": "logging.StreamHandler", "formatter": "operations_json"}
    },
    "formatters": {"operations_json": {"format": "%(message)s"}},
    "loggers": {
        "operations": {"handlers": ["operations_console"], "level": "INFO", "propagate": False}
    },
}


# Internal observability only. Defaults retain the existing alert windows.
def operational_integer(name, default, minimum, maximum):
    try:
        value = int(os.environ.get(name, str(default)))
    except ValueError:
        raise ImproperlyConfigured("Invalid operational threshold") from None
    if not minimum <= value <= maximum:
        raise ImproperlyConfigured("Invalid operational threshold")
    return value


OPS_WORKER_STALE_SECONDS = operational_integer("OPS_WORKER_STALE_SECONDS", 60, 30, 3600)
OPS_BACKLOG_SECONDS = operational_integer("OPS_BACKLOG_SECONDS", 60, 1, 86400)
OPS_RECENT_FAILURE_SECONDS = operational_integer("OPS_RECENT_FAILURE_SECONDS", 900, 60, 86400)
# Zero leaves the additional resource alert disabled until Integration configures it.
OPS_DISK_MIN_FREE_BYTES = operational_integer("OPS_DISK_MIN_FREE_BYTES", 0, 0, 2**63 - 1)
OPS_MEMORY_MAX_PERCENT = operational_integer("OPS_MEMORY_MAX_PERCENT", 0, 0, 100)
OPS_SLOW_OPERATION_MS = operational_integer("OPS_SLOW_OPERATION_MS", 5000, 1, 3600000)
OPS_SLOW_QUERY_MS = operational_integer("OPS_SLOW_QUERY_MS", 500, 1, 3600000)
OPS_OBSERVE_INTERVAL_SECONDS = operational_integer("OPS_OBSERVE_INTERVAL_SECONDS", 300, 60, 86400)

# Independent accountless request controls; never override authentication policy.
ACCESS_REQUEST_TTL_SECONDS = operational_integer("ACCESS_REQUEST_TTL_SECONDS", 1800, 60, 86400)
ACCESS_REQUEST_COOLDOWN_SECONDS = operational_integer(
    "ACCESS_REQUEST_COOLDOWN_SECONDS", 60, 1, 3600
)
ACCESS_REQUEST_EMAIL_LIMIT = operational_integer("ACCESS_REQUEST_EMAIL_LIMIT", 3, 1, 100)
ACCESS_REQUEST_EMAIL_WINDOW = operational_integer("ACCESS_REQUEST_EMAIL_WINDOW", 3600, 60, 86400)
ACCESS_REQUEST_ORIGIN_LIMIT = operational_integer("ACCESS_REQUEST_ORIGIN_LIMIT", 5, 1, 1000)
ACCESS_REQUEST_ORIGIN_WINDOW = operational_integer("ACCESS_REQUEST_ORIGIN_WINDOW", 900, 60, 86400)
ACCESS_REQUEST_GLOBAL_LIMIT = operational_integer("ACCESS_REQUEST_GLOBAL_LIMIT", 100, 1, 10000)
ACCESS_REQUEST_GLOBAL_WINDOW = operational_integer("ACCESS_REQUEST_GLOBAL_WINDOW", 900, 60, 86400)
ACCESS_REQUEST_UNVERIFIED_CAPACITY = operational_integer(
    "ACCESS_REQUEST_UNVERIFIED_CAPACITY", 1000, 1, 10000
)
ACCESS_REQUEST_MAIL_CAPACITY = operational_integer("ACCESS_REQUEST_MAIL_CAPACITY", 200, 1, 10000)
ACCESS_REQUEST_CONFIRM_LIMIT = operational_integer("ACCESS_REQUEST_CONFIRM_LIMIT", 20, 1, 1000)
ACCESS_REQUEST_CONFIRM_WINDOW = operational_integer("ACCESS_REQUEST_CONFIRM_WINDOW", 900, 60, 86400)

ACCESS_REQUEST_WINDOW_SECONDS = operational_integer(
    "ACCESS_REQUEST_WINDOW_SECONDS", 86400, 1800, 604800
)
