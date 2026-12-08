import { api } from "../../shared/api/accessClient";
import { useDelayedLoading } from "../../shared/hooks/useDelayedLoading";
import { InvitationForm } from "./InvitationForm";
import { accountFieldLabels } from "./formLabels";
import "../../shared/ui/DataTable.css";
import { configurationCopy } from "../../shared/access/configurationCopy";
import { SectionHeading } from "../../shared/ui/SectionHeading";
import { SummaryCards } from "../../shared/ui/SummaryCards";
import { accountsApi } from "./api";
import "./AccountsPage.css";
import { type Me, type User, type Page } from "../../shared/api/accessClient";
import {
  can,
  scopes,
  permissionsKey,
  scopeLabel,
  statusLabel,
} from "../../shared/access/permissions";
import { FilterPanel } from "../../shared/ui/FilterPanel";
import { SavedSearches } from "../../shared/ui/SavedSearches";
import { TableSkeleton } from "../../shared/ui/TableColumns";
import { cleanUserSearch, type UserSearch } from "./savedUserSearch";
import { Form, Field, Select } from "../../shared/ui/forms";
import {
  PageHeading,
  Denied,
  Pagination,
  ScopeOptions,
} from "../../shared/ui/feedback";
import { useLoad } from "../../shared/hooks/useLoad";
import { useState, type ReactNode } from "react";
import { AccountsTable } from "./AccountsTable";
import type { UserResponsibilities } from "./AccountResponsibilities";
import type {
  AccountModalMode,
  AccountPermissionsRenderer,
} from "./interactionTypes";
import {
  userQuery,
  userSummaryQuery,
  type ArchivedFilter,
} from "./accountQueries";
import { AccountDetailPage } from "./AccountDetailPage";
import { UiIcon } from "../../shared/ui/UiIcon";
import { AccountReviewTools } from "./AccountReviewTools";

export function AccountsPage({
  me,
  selectedId,
  navigate,
  refresh,
  requestedMode,
  renderPermissionsPanel,
  responsibilityPanel,
  responsibilities,
  onActivity,
  notifyOperation = async () => {},
}: {
  me: Me;
  selectedId?: string;
  navigate: (p: string) => void;
  refresh: () => Promise<void>;
  requestedMode?: AccountModalMode;
  renderPermissionsPanel?: AccountPermissionsRenderer;
  responsibilityPanel?: ReactNode;
  responsibilities?: UserResponsibilities;
  onActivity?: (user: User) => void;
  notifyOperation?: (message: string) => Promise<void>;
}) {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [scope, setScope] = useState("");
  const [page, setPage] = useState(1);
  const [archived, setArchived] = useState<ArchivedFilter>("exclude");
  const [draft, setDraft] = useState({ search: "", status: "", scope: "" });
  const [intent, setIntent] = useState<{
    id: string;
    mode: AccountModalMode;
  }>();
  const modalMode =
    requestedMode ??
    (intent && intent.id === selectedId ? intent.mode : "view");
  const [accepted, setAccepted] = useState<{
    base?: Page<User>;
    rows: Record<string, User>;
  }>();
  const ids = scopes(me, "accounts.read");
  const id = selectedId;
  const query = userQuery(search, status, scope, page, archived);
  const context = JSON.stringify([
    me.user.id,
    me.user.scope_id,
    api.sessionGeneration(),
    permissionsKey(me),
    scope,
  ]);
  const retention = { preserveDataWithin: context };
  const summaryQuery = userSummaryQuery(search, scope, archived);
  const summary = useLoad(
    JSON.stringify([
      "users-summary",
      me.user.id,
      summaryQuery,
      permissionsKey(me),
    ]),
    (signal) =>
      can(me, "accounts.read")
        ? accountsApi.summary(summaryQuery, signal)
        : Promise.resolve(undefined),
    retention,
  );
  const list = useLoad(
    JSON.stringify(["accounts", me.user.id, query, permissionsKey(me)]),
    (signal) =>
      can(me, "accounts.read")
        ? accountsApi.users(query, signal)
        : Promise.resolve({
            count: 0,
            next: null,
            previous: null,
            results: [],
          } as Page<User>),
    retention,
  );
  const delayed = useDelayedLoading(list.busy && !list.data);
  const applied = { search, status, scope, archived };
  const applySearch = (next: UserSearch) => {
    const clean = cleanUserSearch(next, me);
    if (!clean) return;
    setSearch(clean.search);
    setStatus(clean.status);
    setScope(clean.scope);
    setArchived(clean.archived as ArchivedFilter);
    setDraft({
      search: clean.search,
      status: clean.status,
      scope: clean.scope,
    });
    setPage(1);
  };

  return (
    <>
      <PageHeading
        title={configurationCopy.users.title}
        detail={configurationCopy.users.detail}
      />
      {responsibilityPanel}
      <InvitationForm
        me={me}
        onSuccess={async () => {
          list.reload();
          summary.reload();
          await notifyOperation("Invitación solicitada.");
        }}
      />
      {can(me, "accounts.read") ? (
        <section className="card">
          <SectionHeading
            icon="users"
            title="Directorio de usuarios"
            detail="Busca por nombre o correo y filtra por estado."
          />
          {responsibilities?.available && (
            <div
              className="users-responsibility-feedback"
              role={responsibilities.error ? "alert" : "status"}
            >
              {responsibilities.error
                ? "No pudimos consultar las responsabilidades."
                : responsibilities.busy
                  ? "Actualizando responsabilidades de maestras…"
                  : "Responsabilidades según el catálogo consultable."}
              <button
                type="button"
                className="secondary"
                disabled={responsibilities.busy}
                onClick={responsibilities.reload}
              >
                Actualizar responsabilidades
              </button>
            </div>
          )}
          <div
            className="users-load-feedback"
            role={summary.error ? "alert" : "status"}
          >
            {summary.error ||
              (summary.busy && summary.data
                ? "Actualizando cifras; se muestran las anteriores."
                : summary.busy
                  ? ""
                  : summary.previous
                    ? "Se muestran cifras anteriores. Reintenta la consulta."
                    : "Totales de la búsqueda aplicada.")}
            {summary.error && (
              <button className="secondary" onClick={summary.reload}>
                Reintentar cifras
              </button>
            )}
          </div>
          {
            <>
              <p className="muted">
                Totales de todas las personas que coinciden con la búsqueda y el
                área.
              </p>
              <SummaryCards
                label="Totales de usuarios"
                selected={status}
                pending={!summary.data}
                updating={!!summary.data && (summary.busy || summary.previous)}
                onSelect={(value) => {
                  setStatus(value);
                  setDraft((previous) => ({ ...previous, status: value }));
                  setPage(1);
                }}
                items={[
                  {
                    id: "",
                    label: "Todos",
                    count: summary.data?.total,
                    icon: "users",
                  },
                  {
                    id: "active",
                    label: "Activos",
                    count: summary.data?.active,
                    icon: "user",
                  },
                  {
                    id: "pending",
                    label: "Pendientes de activar",
                    count: summary.data?.pending,
                    icon: "mail",
                  },
                  {
                    id: "inactive",
                    label: "Inactivos",
                    count: summary.data?.inactive,
                    icon: "lock",
                  },
                ]}
              />
            </>
          }
          <FilterPanel label="Filtros de usuarios">
            <Form
              fieldLabels={accountFieldLabels}
              text="Buscar"
              reset={false}
              success={false}
              submit={async (v) => {
                setSearch(v.search.trim());
                setStatus(v.status);
                setScope(v.scope_id ?? "");
                setPage(1);
              }}
            >
              <div className="filters">
                <Select
                  name="archived"
                  label="Mostrar usuarios"
                  value={archived}
                  onChange={(value) => {
                    setArchived(
                      value === "only" || value === "all" ? value : "exclude",
                    );
                    setPage(1);
                  }}
                >
                  <option value="exclude">Directorio habitual</option>
                  <option value="only">Archivados</option>
                  <option value="all">Todos, incluidos archivados</option>
                </Select>
                <Field
                  name="search"
                  label="Buscar nombre o correo"
                  type="search"
                  value={draft.search}
                  onChange={(value) =>
                    setDraft((previous) => ({ ...previous, search: value }))
                  }
                  required={false}
                  maxLength={150}
                />
                <Select
                  name="status"
                  label="Estado"
                  required={false}
                  value={draft.status}
                  onChange={(value) =>
                    setDraft((previous) => ({ ...previous, status: value }))
                  }
                >
                  <option value="">Todos</option>
                  <option value="pending">Pendiente</option>
                  <option value="active">Activa</option>
                  <option value="inactive">Inactiva</option>
                </Select>
                {ids.length > 1 && (
                  <Select
                    name="scope_id"
                    label="Área"
                    required={false}
                    value={draft.scope}
                    onChange={(value) =>
                      setDraft((previous) => ({ ...previous, scope: value }))
                    }
                  >
                    <option value="">Todas mis áreas</option>
                    <ScopeOptions ids={ids} me={me} />
                  </Select>
                )}
              </div>
            </Form>
          </FilterPanel>
          <SavedSearches
            userId={me.user.id}
            feature="users"
            authorization={permissionsKey(me)}
            current={applied}
            sanitize={(raw) => cleanUserSearch(raw, me)}
            onApply={applySearch}
            disabled={list.denied}
          />
          {draft.search.trim() !== search && (
            <p className="users-search-draft">
              Búsqueda modificada sin aplicar. Pulsa Buscar para actualizar los
              resultados.
            </p>
          )}
          <div className="users-filter-chips" aria-label="Filtros aplicados">
            {status && (
              <button
                className="users-filter-chip"
                aria-label="Quitar estado aplicado"
                onClick={() => applySearch({ ...applied, status: "" })}
              >
                Estado: {statusLabel[status as keyof typeof statusLabel]}
                <UiIcon name="close" />
              </button>
            )}
            {scope && (
              <button
                className="users-filter-chip"
                aria-label="Quitar área aplicada"
                onClick={() => applySearch({ ...applied, scope: "" })}
              >
                Área: {scopeLabel(scope, me)}
                <UiIcon name="close" />
              </button>
            )}
            {archived !== "exclude" && (
              <button
                className="users-filter-chip"
                aria-label="Quitar filtro de archivados"
                onClick={() => applySearch({ ...applied, archived: "exclude" })}
              >
                {archived === "only" ? "Solo archivados" : "Incluye archivados"}
                <UiIcon name="close" />
              </button>
            )}
            {search && (
              <button
                type="button"
                className="users-filter-chip"
                aria-label={`Quitar búsqueda aplicada: ${search}`}
                title={`Quitar búsqueda aplicada: ${search}`}
                onClick={() => {
                  setSearch("");
                  setDraft((previous) => ({ ...previous, search: "" }));
                  setPage(1);
                }}
              >
                <span>Búsqueda: {search}</span>
                <UiIcon name="close" />
              </button>
            )}
            {(search ||
              status ||
              scope ||
              archived !== "exclude" ||
              draft.search ||
              draft.status ||
              draft.scope) && (
              <button
                type="button"
                className="secondary users-clear-filters"
                onClick={() => {
                  setSearch("");
                  setStatus("");
                  setScope("");
                  setArchived("exclude");
                  setDraft({ search: "", status: "", scope: "" });
                  setPage(1);
                }}
              >
                <UiIcon name="close" /> Limpiar filtros
              </button>
            )}
          </div>
          <div
            className="users-load-feedback"
            role={list.error ? "alert" : "status"}
          >
            {list.error ||
              (list.busy && list.data
                ? "Actualizando; estos registros pertenecen a la consulta anterior."
                : list.previous
                  ? "Se muestran resultados anteriores. Reintenta la consulta."
                  : "")}
            {list.error && (
              <button className="secondary" onClick={list.reload}>
                Reintentar usuarios
              </button>
            )}
          </div>
          {list.data && (
            <>
              <AccountReviewTools
                key={JSON.stringify([context, query, list.data])}
                me={me}
                users={list.data.results}
                busy={list.busy || list.previous}
                onCompleted={async (message) => {
                  list.reload();
                  summary.reload();
                  await notifyOperation(message);
                }}
              />
              <AccountsTable
                selectedId={id}
                onReset={() =>
                  applySearch({
                    search: "",
                    status: "",
                    scope: "",
                    archived: "exclude",
                  })
                }
                users={list.data.results.map((row) =>
                  accepted?.base === list.data
                    ? (accepted?.rows[row.id] ?? row)
                    : row,
                )}
                me={me}
                busy={list.busy}
                responsibilities={responsibilities}
                permissions={!!renderPermissionsPanel}
                onActivity={onActivity}
                onOpen={(user, mode) => {
                  setIntent({ id: user.id, mode });
                  navigate(
                    `/users/${encodeURIComponent(user.id)}${mode === "view" ? "" : `?mode=${mode}`}`,
                  );
                }}
                onProfile={() => navigate("/profile")}
              />
            </>
          )}
          {!list.data && (
            <div
              className={`accounts-initial-frame${delayed ? " is-loading" : ""}`}
              aria-hidden="true"
            >
              {delayed && (
                <TableSkeleton
                  controls
                  labels={[
                    "Identidad",
                    "Área",
                    "Rol",
                    "Estado",
                    "Responsable de",
                    "Acciones",
                  ]}
                />
              )}
            </div>
          )}
          <div className="users-pagination-slot">
            <Pagination
              page={page}
              data={list.data}
              setPage={setPage}
              updating={list.busy || list.previous}
            />
          </div>
        </section>
      ) : (
        !can(me, "accounts.create") && <Denied />
      )}
      {id && (
        <AccountDetailPage
          notifyOperation={notifyOperation}
          key={JSON.stringify([me.user.id, id, permissionsKey(me), modalMode])}
          me={me}
          id={id}
          startMode={modalMode}
          renderPermissionsPanel={renderPermissionsPanel}
          navigate={navigate}
          refresh={refresh}
          onChanged={(updated) => {
            if (updated)
              setAccepted((previous) => ({
                base: list.data,
                rows: {
                  ...(previous && previous.base === list.data
                    ? previous.rows
                    : {}),
                  [updated.id]: updated,
                },
              }));
            list.reload();
            summary.reload();
          }}
        />
      )}
    </>
  );
}
