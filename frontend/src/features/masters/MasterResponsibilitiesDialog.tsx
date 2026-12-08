import { useRef, useState } from "react";
import { ApiError, type Body } from "../../shared/api/accessClient";
import { useLoad } from "../../shared/hooks/useLoad";
import { Modal } from "../../shared/ui/Modal";
import { UiIcon } from "../../shared/ui/UiIcon";
import { SemanticBadge } from "../../shared/ui/SemanticBadge";
import { membershipRoleLabel } from "../../shared/ui/UserAreas";
import {
  TableIconAction,
  TableActionLegend,
} from "../../shared/ui/TableActions";
import { LoadState, Notice } from "../../shared/ui/feedback";
import { mastersApi } from "./api";
import type { Responsibilities } from "./model";
import { useMasterAction } from "./useMasterAction";
import { displayMasterDate } from "./versionEntries";
import {
  MasterResponsibilityEditor,
  type ResponsibilityIntent,
} from "./MasterResponsibilityEditor";
import "./masters.css";
export function MasterResponsibilitiesDialog({
  masterId,
  name,
  context,
  onClose,
}: {
  masterId: string;
  name: string;
  context: string;
  onClose: (changed: boolean) => void;
}) {
  const loaded = useLoad(
    JSON.stringify(["master-responsibilities", context, masterId]),
    (signal) => mastersApi.responsibilities(masterId, signal),
    { preserveDataWithin: JSON.stringify([context, masterId]) },
  );
  const [saved, setSaved] = useState<Responsibilities>();
  const [intent, setIntent] = useState<ResponsibilityIntent>();
  const [denied, setDenied] = useState(false);
  const [needsReload, setNeedsReload] = useState(false);
  const [message, setMessage] = useState("");
  const changed = useRef(false);
  const close = () => onClose(changed.current);
  const action = useMasterAction(context, () => {
    setDenied(true);
    setSaved(undefined);
    setIntent(undefined);
  });
  const value =
    denied || [401, 403, 404].includes(loaded.status ?? 0)
      ? undefined
      : (saved ?? loaded.data);
  const operationBlocked =
    action.busy || needsReload || loaded.busy || loaded.previous;
  const canUpdate = !!value?.available_actions.includes("update");
  function reload() {
    setSaved(undefined);
    setIntent(undefined);
    setNeedsReload(false);
    setDenied(false);
    setMessage("");
    loaded.reload();
  }
  async function save(body: Body<"updateMasterResponsibilities">) {
    try {
      await action.run(async (ensureCurrent) => {
        const result = await mastersApi.updateResponsibilities(masterId, body);
        ensureCurrent();
        changed.current = true;
        setSaved(result);
        setIntent(undefined);
        setMessage(
          "Responsables actualizados. Las cuentas y sus permisos no se han modificado.",
        );
      });
    } catch (failure) {
      if (
        !(failure instanceof ApiError) ||
        failure.status === 409 ||
        failure.status >= 500
      ) {
        changed.current = true;
        setNeedsReload(true);
      }
      throw failure;
    }
  }
  return (
    <Modal
      title={`Responsables de ${name}`}
      icon="users"
      closeLabel="Cerrar responsables"
      className="master-responsibilities-modal master-work-modal"
      busy={action.busy || !!intent}
      onClose={close}
      footer={
        <button
          className="secondary"
          disabled={action.busy || !!intent}
          onClick={close}
        >
          <UiIcon name="close" />
          Cerrar
        </button>
      }
    >
      <aside className="master-responsibility-help">
        <span className="master-help-icon">
          <UiIcon name="help" />
        </span>
        <div>
          <h3>Responsabilidad y permisos</h3>
          <ul>
            <li>
              Las designaciones identifican a quienes mantienen y publican esta
              maestra.
            </li>
            <li>
              Publicar requiere validaciones y permisos vigentes; designar no
              concede permisos.
            </li>
            <li>Retirar una designación conserva la cuenta y su historial.</li>
          </ul>
        </div>
      </aside>
      <div className="master-responsibility-feedback">
        <LoadState {...loaded} />
        <Notice message={action.error} error />
        <Notice message={message} />
      </div>
      {(loaded.error || needsReload || denied) && (
        <button className="secondary" disabled={action.busy} onClick={reload}>
          <UiIcon name="audit" />
          Actualizar responsables
        </button>
      )}
      {needsReload && (
        <p>
          Comprueba el estado actual antes de continuar. No repitas esta
          operación sin actualizar la lista.
        </p>
      )}
      {value && (
        <>
          <h3>Responsables · {value.assignments.length}</h3>
          {canUpdate && (
            <>
              <div className="master-toolbar">
                <button
                  className="master-action master-primary-action"
                  disabled={operationBlocked}
                  onClick={() => setIntent({ kind: "add" })}
                >
                  <UiIcon name="users" />
                  Agregar responsable
                </button>
              </div>
              <TableActionLegend
                items={[
                  { icon: "edit", label: "Cambiar persona", tone: "edit" },
                  {
                    icon: "trash",
                    label: "Retirar designación",
                    tone: "remove",
                  },
                ]}
              />
            </>
          )}
          <div className="master-responsibilities-scroll">
            <table>
              <thead>
                <tr>
                  <th>Nombre</th>
                  <th>Rol en el área</th>
                  <th>Estado</th>
                  <th>Fecha de designación</th>
                  <th>Designado por</th>
                  {canUpdate && <th>Acciones</th>}
                </tr>
              </thead>
              <tbody>
                {value.assignments.map((assignment) => (
                  <tr key={assignment.id}>
                    <td>
                      <div className="master-responsible-identity">
                        <span>{assignment.responsible.display_name}</span>
                        {assignment.responsible_email && (
                          <span className="master-responsible-email">
                            <UiIcon name="mail" />
                            <span>{assignment.responsible_email}</span>
                          </span>
                        )}
                      </div>
                    </td>
                    <td>{membershipRoleLabel(assignment.role)}</td>
                    <td>
                      <SemanticBadge
                        label="Designación activa"
                        tone="success"
                        icon="check"
                      />
                    </td>
                    <td>
                      {assignment.assigned_at ? (
                        <time dateTime={assignment.assigned_at}>
                          {displayMasterDate(assignment.assigned_at)}
                        </time>
                      ) : (
                        "Fecha no registrada"
                      )}
                    </td>
                    <td>
                      {assignment.assigned_by?.display_name ?? "No registrado"}
                    </td>
                    {canUpdate && (
                      <td>
                        <div className="master-version-actions">
                          <TableIconAction
                            icon="edit"
                            label={`Cambiar persona: ${assignment.responsible.display_name}`}
                            tone="edit"
                            disabled={operationBlocked}
                            onClick={() =>
                              setIntent({ kind: "replace", assignment })
                            }
                          />
                          <TableIconAction
                            icon="trash"
                            label={`Retirar designación de ${assignment.responsible.display_name}`}
                            tone="remove"
                            disabled={operationBlocked}
                            onClick={() =>
                              setIntent({ kind: "remove", assignment })
                            }
                          />
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!value.assignments.length && (
            <p>No hay responsables designados para esta maestra.</p>
          )}
          {intent && canUpdate && (
            <MasterResponsibilityEditor
              key={`${value.revision}:${intent.kind}:${intent.assignment?.id ?? "new"}`}
              masterId={masterId}
              masterName={name}
              context={context}
              value={value}
              intent={intent}
              disabled={action.busy || needsReload}
              busy={action.busy}
              needsReload={needsReload}
              onReload={reload}
              onSave={save}
              onCancel={() => setIntent(undefined)}
            />
          )}
        </>
      )}
    </Modal>
  );
}
