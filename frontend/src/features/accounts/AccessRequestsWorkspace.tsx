import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { api, type Me } from "../../shared/api/accessClient";
import { configurationKey } from "../../shared/access/configuration";
import { permissionsKey } from "../../shared/access/permissions";
import { useLoad } from "../../shared/hooks/useLoad";
import { LoadState, PageHeading, Pagination } from "../../shared/ui/feedback";
import { Select } from "../../shared/ui/forms";
import { personalDate } from "../../shared/personalTime";
import { UiIcon } from "../../shared/ui/UiIcon";
import { accessRequestsApi } from "./accessRequestsApi";
import { AccessRequestReview } from "./AccessRequestReview";
import "./accessRequests.css";
export const accessRequestStatus = {
  pending_review: "Pendiente de revisión",
  approved: "Aprobada",
  rejected: "Rechazada",
};
export function AccessRequestsWorkspace(props: {
  me: Me;
  requested: boolean;
  personOpen: boolean;
  onTab: (requests: boolean) => void;
  children: ReactNode;
}) {
  const context = JSON.stringify([
    props.me.user.id,
    api.sessionGeneration(),
    permissionsKey(props.me),
    configurationKey(props.me),
  ]);
  return <AccessRequestsContext key={context} {...props} context={context} />;
}
function AccessRequestsContext({
  me,
  requested,
  personOpen,
  onTab,
  children,
  context,
}: Parameters<typeof AccessRequestsWorkspace>[0] & { context: string }) {
  const options = useLoad(
    JSON.stringify(["administrative-access-request-options", context]),
    accessRequestsApi.options,
  );
  const [blocked, setBlocked] = useState(false);
  const allowed =
    options.data?.can_review_access_requests === true &&
    !options.error &&
    !blocked;
  const [revision, setRevision] = useState(0);
  const count = useLoad(
    JSON.stringify([
      "access-request-count",
      context,
      allowed,
      requested,
      revision,
    ]),
    (signal) =>
      allowed
        ? accessRequestsApi.list({ page: 1, status: "pending_review" }, signal)
        : Promise.resolve(undefined),
  );
  const active = allowed && requested && !personOpen;
  const id = useId();
  return (
    <>
      {allowed && (
        <div
          role="tablist"
          aria-label="Usuarios y solicitudes"
          className="access-request-tabs"
          onKeyDown={(event) => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
              return;
            const tabs = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>(
                '[role="tab"]:not(:disabled)',
              ),
            );
            const index = tabs.indexOf(
              document.activeElement as HTMLButtonElement,
            );
            const next =
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? tabs.length - 1
                  : (index +
                      (event.key === "ArrowLeft" ? -1 : 1) +
                      tabs.length) %
                    tabs.length;
            event.preventDefault();
            tabs[next]?.focus();
            tabs[next]?.click();
          }}
        >
          <button
            id={`${id}-users-tab`}
            role="tab"
            aria-selected={!active}
            tabIndex={active ? -1 : 0}
            aria-controls={`${id}-users`}
            onClick={() => onTab(false)}
          >
            <UiIcon name="users" />
            Usuarios autorizados
          </button>
          <button
            id={`${id}-requests-tab`}
            role="tab"
            aria-selected={!!active}
            tabIndex={active ? 0 : -1}
            aria-controls={`${id}-requests`}
            disabled={personOpen}
            onClick={() => onTab(true)}
          >
            <UiIcon name="mail" />
            Solicitudes
            {count.data && !count.error && (
              <span
                className="access-request-count"
                aria-label={`${count.data.count} pendientes de revisión`}
              >
                {count.data.count}
              </span>
            )}
          </button>
        </div>
      )}
      {(options.error || blocked) && (
        <div className="access-request-options-error">
          <p role="alert">
            {blocked
              ? "El acceso a las solicitudes dejó de estar disponible."
              : "No pudimos comprobar si puedes revisar solicitudes."}
          </p>
          <button
            className="secondary"
            onClick={() => {
              setBlocked(false);
              options.reload();
            }}
          >
            Reintentar autorización
          </button>
        </div>
      )}
      <div
        id={`${id}-users`}
        role={allowed ? "tabpanel" : undefined}
        aria-labelledby={allowed ? `${id}-users-tab` : undefined}
        hidden={!!active}
      >
        {children}
      </div>
      {allowed && (
        <section
          id={`${id}-requests`}
          role="tabpanel"
          aria-labelledby={`${id}-requests-tab`}
          hidden={!active}
        >
          {active && (
            <AccessRequestsList
              me={me}
              context={context}
              onDenied={() => {
                setBlocked(true);
                options.reload();
                setRevision((value) => value + 1);
              }}
              onChanged={() => setRevision((value) => value + 1)}
            />
          )}
        </section>
      )}
    </>
  );
}
function AccessRequestsList({
  me,
  context,
  onDenied,
  onChanged,
}: {
  me: Me;
  context: string;
  onDenied: () => void;
  onChanged: () => void;
}) {
  const [status, setStatus] = useState<
    "pending_review" | "approved" | "rejected" | "all"
  >("pending_review");
  const [page, setPage] = useState(1);
  const [age, setAge] = useState<"all" | "7" | "30">("all");
  const [order, setOrder] = useState<"oldest" | "newest">("oldest");
  const [selected, setSelected] = useState<string>();
  const heading = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const loaded = useLoad(
    JSON.stringify([
      "administrative-access-requests",
      context,
      status,
      page,
      age,
      order,
    ]),
    (signal) => accessRequestsApi.list({ page, status, age, order }, signal),
  );
  const denied = [401, 403, 404].includes(loaded.status ?? 0);
  useLayoutEffect(() => {
    if (denied) onDenied();
  }, [denied, onDenied]);
  return (
    <>
      <div ref={heading}>
        <PageHeading
          title="Solicitudes de acceso"
          detail="Solicitudes con correo confirmado que puedes revisar con tu acceso actual."
        />
      </div>
      <div className="access-request-list-controls">
        <Select
          name="request_age"
          label="Antigüedad"
          required={false}
          value={age}
          onChange={(value) => {
            setAge(value as typeof age);
            setPage(1);
          }}
        >
          <option value="all">Cualquier antigüedad</option>
          <option value="7">Al menos 7 días</option>
          <option value="30">Al menos 30 días</option>
        </Select>
        <Select
          name="request_order"
          label="Ordenar solicitudes"
          required={false}
          value={order}
          onChange={(value) => {
            setOrder(value as typeof order);
            setPage(1);
          }}
        >
          <option value="oldest">Más antiguas primero</option>
          <option value="newest">Más recientes primero</option>
        </Select>
        <Select
          name="request_status"
          label="Estado de la solicitud"
          required={false}
          value={status}
          onChange={(value) => {
            setStatus(value as typeof status);
            setPage(1);
          }}
        >
          <option value="pending_review">Pendientes de revisión</option>
          <option value="approved">Aprobadas</option>
          <option value="rejected">Rechazadas</option>
          <option value="all">Todas</option>
        </Select>
        <button
          className="secondary"
          disabled={loaded.busy}
          onClick={() => {
            setSelected(undefined);
            loaded.reload();
            onChanged();
          }}
        >
          Actualizar solicitudes
        </button>
      </div>
      <LoadState busy={loaded.busy} error={loaded.error} />
      {loaded.data && !denied && (
        <>
          <div className="table-scroll">
            <table className="access-requests-table">
              <caption>
                {loaded.data.count} solicitudes en esta consulta
              </caption>
              <thead>
                <tr>
                  <th>Persona</th>
                  <th>Áreas solicitadas</th>
                  <th>Estado</th>
                  <th>Fecha · Lima</th>
                  <th>Revisión</th>
                </tr>
              </thead>
              <tbody>
                {loaded.data.results.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <strong>
                        {item.first_name} {item.last_name}
                      </strong>
                      <span className="access-request-email">{item.email}</span>
                    </td>
                    <td>
                      {item.requested_areas
                        .map((area) => area.code)
                        .join(" · ")}
                      {item.status === "approved" && (
                        <small>
                          Aprobadas:{" "}
                          {item.approved_areas
                            .map((area) => area.code)
                            .join(" · ")}
                        </small>
                      )}
                    </td>
                    <td>{accessRequestStatus[item.status]}</td>
                    <td>
                      <time dateTime={item.created_at}>
                        {personalDate(item.created_at)}
                      </time>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        aria-label={`Revisar solicitud de ${item.first_name} ${item.last_name}`}
                        onClick={(event) => {
                          opener.current = event.currentTarget;
                          setSelected(item.id);
                        }}
                      >
                        <UiIcon name="eye" />
                        Revisar
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!loaded.data.count && (
            <p>
              No hay solicitudes con este estado dentro de tu acceso actual.
            </p>
          )}
          <Pagination
            data={loaded.data}
            page={page}
            updating={loaded.busy}
            setPage={setPage}
          />
        </>
      )}
      {selected && !denied && (
        <AccessRequestReview
          key={`${context}:${selected}`}
          id={selected}
          context={context}
          me={me}
          onClose={() => {
            setSelected(undefined);
            window.requestAnimationFrame(() => {
              const target = opener.current?.isConnected
                ? opener.current
                : heading.current?.querySelector<HTMLElement>("h1");
              if (target) {
                if (target.tagName === "H1") target.tabIndex = -1;
                target.focus({ preventScroll: true });
              }
            });
          }}
          onDenied={() => {
            setSelected(undefined);
            loaded.reload();
            onDenied();
          }}
          onChanged={() => {
            loaded.reload();
            onChanged();
          }}
        />
      )}
    </>
  );
}
