import type { Me, Page } from "../api/accessClient";
import { scopeLabel } from "../access/permissions";

export function Notice({
  message,
  error = false,
}: {
  message: string;
  error?: boolean;
}) {
  return message ? (
    <div
      className={`notice ${error ? "error" : ""}`}
      role={error ? "alert" : "status"}
      tabIndex={-1}
    >
      {message}
    </div>
  ) : null;
}

export function PageHeading({
  title,
  detail,
}: {
  title: string;
  detail: string;
}) {
  return (
    <div className="page-heading">
      <p className="eyebrow">Back Office</p>
      <h1 tabIndex={-1}>{title}</h1>
      <p>{detail}</p>
    </div>
  );
}

export function Denied() {
  return (
    <Notice error message="No tienes permiso para consultar esta sección." />
  );
}

export function LoadState({ busy, error }: { busy: boolean; error: string }) {
  return (
    <>
      {busy && <p role="status">Cargando…</p>}
      <Notice message={error} error />
    </>
  );
}

export function Pagination({
  page,
  data,
  setPage,
  updating = false,
  disabled = false,
}: {
  page: number;
  data?: Page<unknown>;
  setPage: (n: number) => void;
  updating?: boolean;
  disabled?: boolean;
}) {
  return data ? (
    <div className="pagination">
      <button
        type="button"
        className="secondary"
        disabled={!data.previous || updating || disabled}
        onClick={() => setPage(page - 1)}
      >
        Anterior
      </button>
      <span>
        {updating ? (
          "Actualizando resultados…"
        ) : (
          <>
            Página {page} · {data.count} resultados
          </>
        )}
      </span>
      <button
        type="button"
        className="secondary"
        disabled={!data.next || updating || disabled}
        onClick={() => setPage(page + 1)}
      >
        Siguiente
      </button>
    </div>
  ) : null;
}

export function ScopeOptions({ ids, me }: { ids: string[]; me: Me }) {
  return (
    <>
      {ids.map((id) => (
        <option value={id} key={id}>
          {scopeLabel(id, me)}
        </option>
      ))}
    </>
  );
}
