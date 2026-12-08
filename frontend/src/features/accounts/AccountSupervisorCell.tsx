import { UiIcon } from "../../shared/ui/UiIcon";
import { useEffect, useState } from "react";
import { api } from "../../shared/api/accessClient";
import { useLoad } from "../../shared/hooks/useLoad";
import { Modal } from "../../shared/ui/Modal";
import { LoadState } from "../../shared/ui/feedback";
import "../../shared/ui/UserModal.css";
import { accountsApi } from "./api";
export function AccountSupervisorCell({
  id,
  context,
  name,
}: {
  id: string;
  context: string;
  name: string;
}) {
  const identity = JSON.stringify([id, context, api.sessionGeneration()]);
  const [opened, setOpened] = useState<string>();
  useEffect(() => setOpened(undefined), [identity]);
  return (
    <>
      <button
        className="secondary account-supervisor-action"
        onClick={() => setOpened(identity)}
        aria-label={`Consultar equipo y supervisor de ${name}`}
      >
        <UiIcon name="users" />
        Consultar supervisor
      </button>
      {opened === identity && (
        <SupervisorDialog
          key={identity}
          id={id}
          context={identity}
          name={name}
          onClose={() => setOpened(undefined)}
        />
      )}
    </>
  );
}
function SupervisorDialog({
  id,
  context,
  name,
  onClose,
}: {
  id: string;
  context: string;
  name: string;
  onClose: () => void;
}) {
  const loaded = useLoad(
    JSON.stringify(["user-supervisor-dialog", id, context]),
    (signal) => accountsApi.teamAssignment(id, signal),
  );
  const data =
    loaded.data?.user_id === id && !loaded.denied ? loaded.data : undefined;
  const assignment = data?.current_assignment;
  const supervisor = assignment
    ? data?.eligible_supervisors.find(
        (person) => person.id === assignment.supervisor_id,
      )
    : undefined;
  const assignedAt =
    assignment?.started_at && Number.isFinite(Date.parse(assignment.started_at))
      ? assignment.started_at
      : undefined;
  return (
    <Modal
      title={`Equipo y supervisor de ${name}`}
      icon="users"
      className="user-context-modal user-supervisor-modal"
      closeLabel="Cerrar equipo y supervisor"
      onClose={onClose}
      footer={
        <button className="secondary" onClick={onClose}>
          <UiIcon name="close" />
          Cerrar
        </button>
      }
    >
      <LoadState busy={loaded.busy} error={loaded.error} />
      {loaded.error && !loaded.denied && (
        <button className="secondary" onClick={loaded.reload}>
          Reintentar consulta
        </button>
      )}
      {data && (
        <>
          <dl className="user-supervisor-data">
            <div>
              <dt>Persona</dt>
              <dd>{name}</dd>
            </div>
            <div>
              <dt>Área</dt>
              <dd>{data.area.name}</dd>
            </div>
          </dl>
          <section className="user-supervisor-assignment">
            <h3>Supervisor actual</h3>
            {assignment ? (
              <>
                <p>
                  {supervisor?.display_name ??
                    "Supervisor asignado · nombre no disponible"}
                </p>
                {assignedAt && (
                  <dl className="user-supervisor-data">
                    <div>
                      <dt>Fecha de asignación · hora de Lima</dt>
                      <dd>
                        <time dateTime={assignedAt}>
                          {new Date(assignedAt).toLocaleString("es-PE", {
                            timeZone: "America/Lima",
                          })}
                        </time>
                      </dd>
                    </div>
                  </dl>
                )}
              </>
            ) : (
              <p className="user-supervisor-empty">
                <UiIcon name="users" />
                Sin supervisor asignado
              </p>
            )}
          </section>
        </>
      )}
    </Modal>
  );
}
