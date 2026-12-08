import { Link } from "react-router";
import type { components } from "../../contract";
import { api, type Me } from "../../shared/api/accessClient";
import { permissionsKey } from "../../shared/access/permissions";
import { configurationKey } from "../../shared/access/configuration";
import { useLoad } from "../../shared/hooks/useLoad";
import { UiIcon } from "../../shared/ui/UiIcon";
import { ActionBar } from "../../shared/ui/ActionBar";

export function WorkAttention({
  me,
  refreshRevision = 0,
}: {
  me: Me;
  refreshRevision?: number;
}) {
  const context = JSON.stringify([
    me.user.id,
    api.sessionGeneration(),
    permissionsKey(me),
    configurationKey(me),
  ]);
  const options = useLoad(
    `attention-options:${context}:${refreshRevision}`,
    (signal) =>
      api.request<components["schemas"]["AdministrativeAccessRequestOptions"]>(
        "/users/access-request-options",
        "GET",
        undefined,
        signal,
      ),
  );
  const allowed =
    options.data?.can_review_access_requests === true && !options.error;
  const requests = useLoad(
    `attention-requests:${context}:${allowed}:${refreshRevision}`,
    (signal) =>
      allowed
        ? api.request<components["schemas"]["AccessRequestPage"]>(
            "/users/access-requests?status=pending_review&page=1",
            "GET",
            undefined,
            signal,
          )
        : Promise.resolve(undefined),
  );
  const jobs = useLoad(
    `attention-jobs:${context}:${refreshRevision}`,
    (signal) =>
      api.request<components["schemas"]["OwnOperationJobsPage"]>(
        "/jobs?status=failed&page=1",
        "GET",
        undefined,
        signal,
      ),
  );
  return (
    <section className="home-attention" aria-label="Pendientes por revisar">
      <h2>Pendientes por revisar</h2>
      <ActionBar label="Consultas de pendientes">
        {allowed &&
          !requests.error &&
          requests.data &&
          requests.data.count > 0 && (
            <Link to="/users?tab=access-requests">
              <UiIcon name="mail" />
              {requests.data.count} solicitudes pendientes
            </Link>
          )}
        {!jobs.error && jobs.data && jobs.data.count > 0 && (
          <Link to="/operations">
            <UiIcon name="flow" />
            {jobs.data.count} operaciones con error
          </Link>
        )}
      </ActionBar>
      {!options.busy &&
        !requests.busy &&
        !jobs.busy &&
        !options.error &&
        !requests.error &&
        !jobs.error &&
        jobs.data?.count === 0 &&
        (!allowed || requests.data?.count === 0) && (
          <p className="home-empty">
            No hay avisos pendientes en tus accesos actuales.
          </p>
        )}
      {(options.busy || requests.busy || jobs.busy) && (
        <p role="status">Actualizando pendientes…</p>
      )}
      {(options.error || requests.error || jobs.error) && (
        <p role="status">
          No se pudo completar la consulta de pendientes.{" "}
          <button
            className="secondary"
            onClick={() => {
              options.reload();
              requests.reload();
              jobs.reload();
            }}
          >
            Reintentar
          </button>
        </p>
      )}
    </section>
  );
}
