import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api, errorOf } from "../../shared/api/accessClient";
import { Notice, PageHeading } from "../../shared/ui/feedback";
import { useSession } from "../auth/public";
import { SwaggerViewer } from "./SwaggerViewer";
import {
  loadSchema,
  sessionResponseKind,
  type ApiSchema,
  type SwaggerResponse,
} from "./docsTransport";
import "./docs.css";

export default function DocsPage() {
  const [schema, setSchema] = useState<ApiSchema>();
  const [error, setError] = useState("");
  const [csrfReady, setCsrfReady] = useState(false);
  const [csrfBusy, setCsrfBusy] = useState(false);
  const { me, acceptDocsLogin, clearSession } = useSession();

  useEffect(() => {
    const controller = new AbortController();
    void loadSchema(controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setSchema(value);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(errorOf(err));
      });
    return () => controller.abort();
  }, []);

  async function prepareCsrf() {
    setCsrfBusy(true);
    setError("");
    try {
      await api.renewCsrf();
      setCsrfReady(true);
    } catch (err) {
      setError(errorOf(err));
    } finally {
      setCsrfBusy(false);
    }
  }

  async function onResponse(response: SwaggerResponse) {
    const kind = sessionResponseKind(response);
    if (kind === "login") {
      await acceptDocsLogin();
    }
    if (kind === "retire" || kind === "expired")
      clearSession(
        kind === "expired"
          ? me || response.obj?.code === "session_expired"
            ? "Tu sesión terminó. Inicia sesión para probar operaciones protegidas."
            : "Inicia sesión para probar operaciones protegidas."
          : "Sesión cerrada. Puedes seguir consultando el contrato.",
        false,
      );
  }

  return (
    <section className="api-docs">
      <PageHeading
        title="Documentación de la API"
        detail="Contrato compartido de acceso para el entorno local de prueba."
      />
      <div className="docs-guidance">
        <div>
          <strong>
            {me
              ? `Sesión activa: ${me.user.display_name}`
              : "Consulta pública · Operaciones protegidas por sesión"}
          </strong>
          <p>
            Para probar operaciones protegidas, inicia sesión desde el acceso o
            ejecuta el login de la API. El navegador envía la cookie; no
            necesitas copiarla.
          </p>
          <p>
            Las mutaciones obtienen CSRF antes de ejecutarse. Prueba únicamente
            con datos sintéticos: ejecutar una operación puede modificar cuentas
            y sesiones.
          </p>
          <Link to="/login">Ir al acceso</Link>
        </div>
        <button disabled={csrfBusy} onClick={() => void prepareCsrf()}>
          {csrfBusy ? "Preparando…" : "Preparar CSRF"}
        </button>
      </div>
      {csrfReady && (
        <Notice message="Protección CSRF preparada. Se añadirá automáticamente antes de cada mutación." />
      )}
      <Notice error message={error} />
      {schema ? (
        <SwaggerViewer
          schema={schema}
          onResponse={onResponse}
          onError={setError}
        />
      ) : (
        !error && <p role="status">Cargando el contrato…</p>
      )}
    </section>
  );
}
