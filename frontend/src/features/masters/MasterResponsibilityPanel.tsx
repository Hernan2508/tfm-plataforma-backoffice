import { useState } from "react";
import { useSearchParams } from "react-router";
import { api, type Me, type Master } from "../../shared/api/accessClient";
import { permissionsKey } from "../../shared/access/permissions";
import { useLoad } from "../../shared/hooks/useLoad";
import { Select } from "../../shared/ui/forms";
import { LoadState } from "../../shared/ui/feedback";
import { UiIcon } from "../../shared/ui/UiIcon";
import { hasOperation } from "./model";
import { MasterResponsibilitiesDialog } from "./MasterResponsibilitiesDialog";
export function MasterResponsibilityPanel({
  me,
  loadMasters,
  onChanged,
}: {
  me: Me;
  loadMasters: (signal?: AbortSignal) => Promise<{ results: Master[] }>;
  onChanged?: () => void;
}) {
  const allowed = me.capabilities.some(
    (grant) => grant.capability === "masters.delegate",
  );
  const context = JSON.stringify([
    me.user.id,
    api.sessionGeneration(),
    permissionsKey(me),
  ]);
  const [params] = useSearchParams();
  const [selected, setSelected] = useState(params.get("master") ?? "");
  const [open, setOpen] = useState(false);
  const list = useLoad(
    JSON.stringify(["responsibility-masters", context]),
    (signal) => (allowed ? loadMasters(signal) : Promise.resolve(undefined)),
  );
  const masters =
    list.data?.results.filter(
      (master) => !!master.kind && hasOperation(master, "delegate"),
    ) ?? [];
  const master = masters.find((item) => item.id === selected) ?? masters[0];
  if (!allowed) return null;
  return (
    <section className="card master-responsibility-panel">
      <h2>Responsables de maestras</h2>
      <p>
        Gestiona designaciones vigentes sin cambiar cuentas ni conceder
        permisos.
      </p>
      <LoadState {...list} />
      {list.error && (
        <button className="secondary" onClick={list.reload}>
          Reintentar maestras
        </button>
      )}
      {master && (
        <>
          <Select
            name="master"
            label="Maestra"
            value={master.id}
            onChange={setSelected}
          >
            {masters.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </Select>
          <button
            className="master-action master-action-import"
            onClick={() => setOpen(true)}
          >
            <UiIcon name="users" />
            Gestionar responsables
          </button>
        </>
      )}
      {!list.busy && !list.error && !master && (
        <p>No hay maestras sobre las que puedas gestionar responsables.</p>
      )}
      {open && master && (
        <MasterResponsibilitiesDialog
          key={`${context}:${master.id}`}
          masterId={master.id}
          name={master.name}
          context={context}
          onClose={(changed) => {
            setOpen(false);
            if (changed) {
              list.reload();
              onChanged?.();
            }
          }}
        />
      )}
    </section>
  );
}
