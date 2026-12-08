FROM python:3.14.8-slim-bookworm@sha256:48b13b003dda20b16f9442b8475aa05fe21bf6579a8c881db92ffb4d8fd20f83 AS base
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app/backend
COPY requirements.lock /app/backend/requirements.lock
RUN pip install --no-cache-dir --require-hashes -r requirements.lock && useradd --create-home --uid 10001 app
COPY --chown=app:app . /app/backend
USER app
EXPOSE 8000
CMD ["gunicorn", "config.wsgi:application", "--bind", "0.0.0.0:8000", "--workers", "2", "--timeout", "300", "--access-logfile", "/dev/null", "--error-logfile", "-"]

# Development checks are isolated from the default runtime image.
FROM base AS quality
USER root
RUN pip install --no-cache-dir --require-hashes -r requirements-dev.lock
USER app

# Default builds remain runtime-only for application and mail worker.
FROM base AS runtime
