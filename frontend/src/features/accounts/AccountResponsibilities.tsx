import { useState } from "react";
import { api, type Master } from "../../shared/api/accessClient";
import { Modal } from "../../shared/ui/Modal";
import { UiIcon } from "../../shared/ui/UiIcon";
import "../../shared/ui/UserModal.css";
export type UserResponsibilities = {
  masters: Master[];
  available: boolean;
  busy: boolean;
  error: string;
  reload: () => void;
};
export function AccountResponsibilities({
  userId,
  userName,
  context,
  catalog,
}: {
  userId: string;
  userName: string;
  context: string;
  catalog?: UserResponsibilities;
}) {
  const identity = JSON.stringify([
    context,
    api.sessionGeneration(),
    userId,
    userName,
    catalog?.available,
    catalog?.busy,
    catalog?.error,
    catalog?.masters.map((master) => [
      master.id,
      master.name,
      master.kind,
      master.responsibles?.map((person) => person.id),
    ]),
  ]);
  return (
    <ResponsibilitiesCell
      key={identity}
      userId={userId}
      userName={userName}
      catalog={catalog}
    />
  );
}
function ResponsibilitiesCell({
  userId,
  userName,
  catalog,
}: {
  userId: string;
  userName: string;
  catalog?: UserResponsibilities;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  if (!catalog?.available)
    return <span className="muted">Sin información consultable</span>;
  const assigned = catalog.masters.filter((master) =>
    master.responsibles?.some((person) => person.id === userId),
  );
  const incomplete = catalog.masters.some((master) => !master.responsibles);
  const ready = !catalog.busy && !catalog.error;
  if (ready && !incomplete && assigned.length === 0)
    return (
      <span
        className="muted account-responsibility-empty"
        title="En el catálogo que puedes consultar."
      >
        Sin asignaciones
        <span className="account-responsibility-context">
          {" "}
          en el catálogo que puedes consultar.
        </span>
      </span>
    );
  const query = search.trim().toLocaleLowerCase("es");
  const shown = assigned.filter((master) =>
    master.name.toLocaleLowerCase("es").includes(query),
  );
  return (
    <>
      <button
        type="button"
        className="secondary account-responsibility-trigger"
        data-count-state={
          !ready
            ? "unavailable"
            : incomplete
              ? "partial"
              : assigned.length
                ? "assigned"
                : "empty"
        }
        aria-label={`Consultar maestras a cargo de ${userName}`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <UiIcon name="catalog" />
        {catalog.error
          ? "No disponible"
          : catalog.busy
            ? "Consultando…"
            : `${assigned.length} ${incomplete ? "conocidas" : assigned.length === 1 ? "maestra" : "maestras"}`}
      </button>
      {open && (
        <Modal
          title={`Maestras a cargo de ${userName}`}
          icon="catalog"
          className="user-context-modal account-responsibilities-modal"
          closeLabel="Cerrar maestras a cargo"
          onClose={() => setOpen(false)}
          footer={
            <button className="secondary" onClick={() => setOpen(false)}>
              <UiIcon name="close" />
              Cerrar
            </button>
          }
        >
          <p className="muted account-responsibility-coverage">
            Solo se muestran las asignaciones del catálogo consultable. Otras
            maestras pueden no estar incluidas.
          </p>
          {catalog.error ? (
            <div role="alert">
              <p>No pudimos consultar las responsabilidades.</p>
              <button className="secondary" onClick={catalog.reload}>
                <UiIcon name="clock" />
                Reintentar consulta
              </button>
            </div>
          ) : catalog.busy ? (
            <p role="status">Consultando responsabilidades…</p>
          ) : (
            <>
              {incomplete && (
                <p className="notice">
                  Hay designaciones pendientes de consultar. La cantidad muestra
                  únicamente asignaciones conocidas.
                </p>
              )}
              {assigned.length > 8 && (
                <label className="field account-responsibility-search">
                  Buscar entre estas maestras
                  <input
                    type="search"
                    maxLength={150}
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </label>
              )}
              {ready && assigned.length > 0 ? (
                <>
                  <p className="muted">
                    {shown.length} de {assigned.length} asignaciones conocidas
                  </p>
                  {shown.length ? (
                    <ul
                      className="account-responsibility-list"
                      aria-label={`Maestras consultables de ${userName}`}
                    >
                      {shown.map((master) => (
                        <li key={master.id}>
                          <UiIcon name="layers" />
                          <span>{master.name}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p>No hay coincidencias en estas maestras.</p>
                  )}
                </>
              ) : (
                <p>
                  {incomplete
                    ? "No hay asignaciones confirmadas para esta persona en la parte consultada."
                    : "Sin maestras asignadas en este catálogo consultable."}
                </p>
              )}
            </>
          )}
        </Modal>
      )}
    </>
  );
}
