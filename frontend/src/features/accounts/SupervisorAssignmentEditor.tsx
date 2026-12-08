import { useEffect, useRef, useState } from "react";
import {
  api,
  ApiError,
  type Me,
  type User,
} from "../../shared/api/accessClient";
import {
  configurationAreaAdmin,
  configurationKey,
} from "../../shared/access/configuration";
import { can } from "../../shared/access/permissions";
import { useLoad } from "../../shared/hooks/useLoad";
import { Form, Select } from "../../shared/ui/forms";
import { LoadState } from "../../shared/ui/feedback";
import { SectionHeading } from "../../shared/ui/SectionHeading";
import { UiIcon } from "../../shared/ui/UiIcon";
import { accountsApi } from "./api";
export function SupervisorAssignmentEditor(props: {
  me: Me;
  user: User;
  busy?: boolean;
  onDirty: (dirty: boolean) => void;
  onBusy: (busy: boolean) => void;
  onSaved: () => Promise<void>;
  onDenied: () => void;
}) {
  const { me, user } = props;
  if (
    user.id === me.user.id ||
    user.archived_at ||
    !configurationAreaAdmin(me, user.scope_id) ||
    !can(me, "accounts.update", user.scope_id)
  )
    return null;
  return (
    <AssignmentWorkflow
      key={JSON.stringify([
        me.user.id,
        user.id,
        api.sessionGeneration(),
        configurationKey(me),
      ])}
      {...props}
    />
  );
}
function AssignmentWorkflow({
  me,
  user,
  busy = false,
  onDirty,
  onBusy,
  onSaved,
  onDenied,
}: Parameters<typeof SupervisorAssignmentEditor>[0]) {
  const context = JSON.stringify([
    me.user.id,
    user.id,
    api.sessionGeneration(),
    configurationKey(me),
  ]);
  const loaded = useLoad(
    JSON.stringify(["supervisor-assignment", context]),
    (signal) => accountsApi.teamAssignment(user.id, signal),
  );
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const [uncertain, setUncertain] = useState(false);
  const [version, setVersion] = useState(0);
  const state = loaded.data;
  if (loaded.status === 403 || loaded.status === 404) return null;
  if (state && !state.available_actions.includes("assign_supervisor"))
    return null;
  return (
    <section className="account-management">
      <LoadState busy={loaded.busy} error={loaded.error} />
      {loaded.error && (
        <button className="secondary" onClick={loaded.reload}>
          <UiIcon name="eye" />
          Reintentar supervisor
        </button>
      )}
      {state &&
        state.user_id === user.id &&
        state.scope_id === user.scope_id &&
        state.available_actions.includes("assign_supervisor") &&
        !loaded.busy && (
          <>
            <SectionHeading
              icon="users"
              title="Supervisor responsable"
              detail={`Asignación explícita dentro de ${state.area.name}.`}
            />
            <Form
              key={`${state.revision}:${version}`}
              text="Guardar supervisor"
              submitIcon="check"
              success={false}
              disabled={busy || uncertain}
              reset={false}
              submit={async (values) => {
                const generation = api.sessionGeneration();
                const current = () =>
                  live.current && generation === api.sessionGeneration();
                onBusy(true);
                try {
                  const result = await accountsApi.updateTeamAssignment(
                    user.id,
                    {
                      expected_revision: state.revision,
                      supervisor_id: values.supervisor_id || null,
                    },
                  );
                  if (!current()) return;
                  if (result.user_id !== user.id)
                    throw new Error(
                      "No pudimos validar la respuesta de asignación. Actualiza el estado antes de repetir.",
                    );
                  onDirty(false);
                  setVersion((value) => value + 1);
                  loaded.reload();
                  await onSaved();
                } catch (error) {
                  if (!current()) return;
                  if (
                    error instanceof ApiError &&
                    [401, 403, 404].includes(error.status)
                  ) {
                    onDirty(false);
                    onDenied();
                  } else if (!(
                    error instanceof ApiError && error.status === 400
                  ))
                    setUncertain(true);
                  throw error;
                } finally {
                  if (generation === api.sessionGeneration()) onBusy(false);
                }
              }}
            >
              <div onChangeCapture={() => onDirty(true)}>
                <SupervisorChoice state={state} />
                <p className="muted">
                  Cambiar o retirar la asignación puede cerrar sesiones e
                  invalidar enlaces de las personas afectadas. Conserva el
                  historial y no concede permisos.
                </p>
                <label className="check">
                  <input type="checkbox" required />
                  Confirmo la asignación de supervisor y sus efectos sobre el
                  acceso.
                </label>
              </div>
            </Form>
            {uncertain && (
              <div role="alert">
                <p>
                  El estado cambió o el resultado es incierto. Consulta el
                  estado antes de repetir la operación.
                </p>
                <button
                  className="secondary"
                  onClick={() => {
                    setUncertain(false);
                    onDirty(false);
                    loaded.reload();
                  }}
                >
                  <UiIcon name="eye" />
                  Actualizar asignación
                </button>
              </div>
            )}
          </>
        )}
    </section>
  );
}
function SupervisorChoice({
  state,
}: {
  state: Awaited<ReturnType<typeof accountsApi.teamAssignment>>;
}) {
  const [selected, setSelected] = useState(
    state.current_assignment?.supervisor_id ?? "",
  );
  return (
    <Select
      name="supervisor_id"
      label="Supervisor responsable del grupo"
      required={false}
      value={selected}
      onChange={setSelected}
    >
      <option value="">Sin supervisor asignado</option>
      {state.current_assignment &&
        !state.eligible_supervisors.some(
          (person) => person.id === state.current_assignment?.supervisor_id,
        ) && (
          <option value={state.current_assignment.supervisor_id}>
            Asignación vigente (supervisor no elegible)
          </option>
        )}
      {state.eligible_supervisors.map((person) => (
        <option key={person.id} value={person.id}>
          {person.display_name}
        </option>
      ))}
    </Select>
  );
}
