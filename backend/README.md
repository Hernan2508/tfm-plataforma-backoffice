# Backend

Monolito modular Django. La instalación de revisión se describe en el README raíz.

Los contratos se montan en `/app/contracts`. PostgreSQL conserva las entidades e históricos; Redis gestiona límites de acceso; los trabajadores procesan correo y tareas. La configuración de revisión captura correo en Mailpit y utiliza direcciones sintéticas `.test`.

El administrador inicial se crea con `python manage.py bootstrap_local --email administrador@tfm.test`. La contraseña se solicita por entrada oculta; nunca debe colocarse en argumentos o documentación.

`GET /health` comprueba el proceso y `GET /ready` su disponibilidad. `GET /api/schema/` sirve el contrato OpenAPI. Las operaciones requieren autenticación, contexto de usuario y comprobaciones de permisos. Las sesiones usan cookies; las mutaciones deben respetar CSRF.

Las migraciones se conservan en cada módulo. Las pruebas están en `tests/`; las comprobaciones de límites entre módulos y calidad se encuentran en `tools/`. Los Dockerfile separan los destinos `runtime` y `quality`.
