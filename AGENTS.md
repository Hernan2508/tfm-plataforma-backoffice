# Instrucciones técnicas para esta edición pública

- Trabajar con datos sintéticos; no incorporar `.env`, secretos, bases de datos, archivos operativos, fotografías o respaldos.
- Consultar `README.md`, los contratos y las pruebas del módulo antes de modificarlo.
- Conservar el monolito modular Django y la separación React `app/features/shared`.
- Comprobar permisos en el servidor y conservar auditoría y versiones históricas.
- No convertir el acceso público al código en una autorización de despliegue corporativo.
- Usar `compose.review.yaml` con el proyecto `tfm-review` para revisión independiente.
- No afirmar pruebas, resultados de usabilidad o rendimiento sin evidencias de la ejecución concreta.
