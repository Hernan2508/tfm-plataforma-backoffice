# Plataforma Back Office — TFM

Implementación académica de una plataforma Back Office que centraliza el mantenimiento de datos maestros y la preparación de cargas de trabajo a partir de archivos, con control de acceso por ámbitos y trazabilidad.

Esta edición académica permite revisar la implementación. Contiene código, migraciones, contratos, pruebas y configuración de ejemplo; **no contiene cuentas reales, contraseñas, bases de datos, archivos operativos, fotografías, respaldos ni la memoria del TFM**. No sustituye las aplicaciones de origen ni constituye un despliegue corporativo autorizado.

## Funcionalidades

- Acceso, invitaciones, recuperación de contraseña, sesiones, perfiles y auditoría.
- Usuarios, áreas, roles, permisos por ámbito y delegación controlada.
- Matriz Única y Backs Agrupados por periodo mensual; Maestra Personal por día.
- Importación CSV con validación, mantenimiento manual, versiones, responsables y exportación.
- Pretemporal: importación de ZIP/CSV, clasificación de pendientes y recepcionados.
- Cargas de trabajo: cruce con Backs Agrupados, selección COM, agrupación por back y descarga individual o conjunta.
- Interfaz adaptable, temas claro/oscuro y animaciones que respetan movimiento reducido.

## Organización

| Carpeta | Contenido |
| --- | --- |
| `backend/access` | Identidad, autorización, sesiones, cuentas y correo |
| `backend/maestras` | Maestras, validación, importaciones y versiones |
| `backend/workloads` | Pretemporal y cargas de trabajo |
| `backend/notifications` | Notificaciones y bandeja personal |
| `backend/operations` | Trabajadores y comprobaciones operativas |
| `frontend/src/app` | Composición y rutas |
| `frontend/src/features` | Funcionalidades de la interfaz |
| `frontend/src/shared` | Componentes, API, temas y utilidades compartidas |
| `contracts` | OpenAPI y parámetros locales de acceso |
| `tests` | Pruebas de integración y navegador |
| `scripts` | Herramientas técnicas de desarrollo y verificación |

El backend es un monolito modular Django con PostgreSQL y Redis. El frontend utiliza React y TypeScript, compilados con Vite y servidos por Nginx. Mailpit captura el correo de la demostración: no se envían mensajes reales en la configuración de revisión.

## Revisión local con Docker

Requisitos: Git, Docker con Compose **2.24.4 o posterior** (por `!override`) y PowerShell 7 para generar la configuración. Los Dockerfile y los archivos de dependencias fijan las versiones utilizadas por el proyecto; la primera construcción necesita Internet.

```powershell
git clone https://github.com/Hernan2508/tfm-plataforma-backoffice.git
cd tfm-plataforma-backoffice
./scripts/init-local.ps1
```

El último comando genera secretos aleatorios en `.env`, ignorado por Git, sin mostrarlos. Conserva ese archivo para volver a utilizar la misma base de datos. No compartas su contenido.

Ejecuta estos comandos desde la carpeta clonada:

```powershell
docker compose -p tfm-review -f compose.yaml -f compose.review.yaml --profile application build backend frontend
docker compose -p tfm-review -f compose.yaml -f compose.review.yaml --profile application up -d postgres redis mailpit
docker compose -p tfm-review -f compose.yaml -f compose.review.yaml --profile application run --rm --no-deps --user 0 backend chown 10001:10001 /var/lib/tfm/maestras
docker compose -p tfm-review -f compose.yaml -f compose.review.yaml --profile application run --rm --no-deps backend python manage.py migrate --noinput
docker compose -p tfm-review -f compose.yaml -f compose.review.yaml --profile application up -d --no-build backend frontend mail-worker platform-worker
docker compose -p tfm-review -f compose.yaml -f compose.review.yaml --profile application exec backend python manage.py bootstrap_local --email administrador@tfm.test
```

La última instrucción solicita una contraseña oculta elegida por el revisor, conforme a la política local. No hay contraseña universal ni cuentas personales incluidas. El bootstrap es idempotente: no cambia la contraseña de una cuenta ya existente.

- Aplicación: <http://localhost:25173/login>
- Contrato y explorador de API: <http://localhost:25173/docs>
- Correos capturados: <http://localhost:28025>

La instalación empieza vacía y crea únicamente el administrador y los ámbitos sintéticos de bootstrap. Los datos, designaciones y cargas de la demostración del autor no se distribuyen. Las pruebas contienen sus propios escenarios sintéticos; el catálogo operativo y los permisos de una instalación nueva requieren configuración explícita.

`compose.review.yaml` emplea imágenes, volúmenes y puertos propios. Debe usarse junto con `compose.yaml` y el nombre de proyecto `tfm-review`. Publica sólo en localhost. No utilices los perfiles privados ni el correo Gmail para esta revisión.

Para detener y volver a iniciar **sin eliminar los datos**:

```powershell
docker compose -p tfm-review -f compose.yaml -f compose.review.yaml --profile application stop
docker compose -p tfm-review -f compose.yaml -f compose.review.yaml --profile application start
```

## Pruebas y comprobaciones

Las pruebas incluidas son código ejecutable, no un certificado de que toda la suite pase en cualquier equipo. La publicación pública no convierte resultados históricos del piloto en una nueva evaluación de rendimiento o usabilidad.

Frontend, con Node compatible con `frontend/package.json`:

```powershell
cd frontend
npm ci
npm run typecheck
npm run lint
npm test
npm run build
```

Backend, una vez preparado el entorno de revisión:

```powershell
docker compose -p tfm-review -f compose.yaml -f compose.review.yaml --profile application exec backend python manage.py check
docker compose -p tfm-review -f compose.yaml -f compose.review.yaml --profile application exec backend python manage.py test tests --noinput
```

Django crea una base de pruebas separada. Las pruebas de integración, concurrencia y navegador pueden requerir servicios y fixtures adicionales: consulta sus configuraciones antes de ejecutarlas. Nunca apuntes pruebas a una instalación que contenga datos operativos.

## Alcance académico y seguridad

La aplicación fue presentada y probada de forma exploratoria en un piloto. La evaluación formal de usabilidad y la comparación de tiempos son trabajo posterior pendiente, tal como se distingue en la memoria.

Los parámetros de `contracts/local-access-policy.json` son valores locales ajustables, no condiciones corporativas aprobadas. La puesta en producción requeriría revisar infraestructura, operación, protección de datos y requisitos de la organización.

Esta copia parte de una instantánea del código, sin trasladar el historial privado de desarrollo. Las referencias personales de configuración se sustituyeron por ejemplos. Los scripts históricos de despliegue que dependen de `.artifacts`, inventarios privados o rutas del equipo del autor se conservan para revisión técnica, pero **no son la entrada de instalación pública**; utiliza el procedimiento anterior.

No publiques incidencias con archivos reales, datos personales, tokens o contraseñas. Los nombres de sistemas y marcas que aparezcan en la interfaz describen el contexto del proyecto y no implican una publicación oficial de esas organizaciones. No se ha añadido una licencia de redistribución; su elección queda a decisión del autor.
