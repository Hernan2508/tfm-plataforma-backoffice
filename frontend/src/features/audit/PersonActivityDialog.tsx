import { useState } from "react";
import { api, type Me, type User } from "../../shared/api/accessClient";
import { configurationKey } from "../../shared/access/configuration";
import { permissionsKey } from "../../shared/access/permissions";
import { canReadPersonActivity } from "../../shared/access/personActivity";
import { useLoad } from "../../shared/hooks/useLoad";
import { Modal } from "../../shared/ui/Modal";
import "../../shared/ui/UserModal.css";
import { LoadState, Pagination } from "../../shared/ui/feedback";
import { UiIcon } from "../../shared/ui/UiIcon";
import { auditApi } from "./api";
import { ActivityTable } from "./ActivityTable";
import { ActivityDetail } from "./ActivityDetail";
import { activityQuery, recentPeriod } from "./activityQueries";
import "./activity.css";

type Person = Pick<
  User,
  "id" | "display_name" | "scope_id" | "area_memberships"
>;
export function PersonActivityDialog({
  me,
  person,
  onClose,
}: {
  me: Me;
  person: Person;
  onClose: () => void;
}) {
  const context = JSON.stringify([
    me.user.id,
    api.sessionGeneration(),
    permissionsKey(me),
    configurationKey(me),
    person.id,
    person.scope_id,
    person.area_memberships,
  ]);
  if (!canReadPersonActivity(me, person)) return null;
  return (
    <AuthorizedPersonActivity
      key={context}
      context={context}
      me={me}
      person={person}
      onClose={onClose}
    />
  );
}
function AuthorizedPersonActivity({
  context,
  me,
  person,
  onClose,
}: {
  context: string;
  me: Me;
  person: Person;
  onClose: () => void;
}) {
  const [page, setPage] = useState(1);
  const [period] = useState(() => recentPeriod(7));
  const [selection, setSelection] = useState<string>();
  const query = activityQuery(
    {
      ...period,
      user_id: person.id,
      scope_id: "",
      search: "",
      action: "",
      outcome: "",
    },
    page,
  );
  const list = useLoad(
    JSON.stringify(["person-activity", context, query]),
    (signal) => auditApi.events(query, signal),
    { preserveDataWithin: context },
  );
  const selected =
    !list.busy && !list.previous && !list.denied
      ? list.data?.results.find((event) => event.id === selection)
      : undefined;
  return (
    <Modal
      title={`Actividad de ${person.display_name}`}
      closeLabel={`Cerrar actividad de ${person.display_name}`}
      icon="audit"
      className="user-context-modal person-activity-modal"
      onClose={onClose}
      footer={
        <button className="secondary" onClick={onClose}>
          <UiIcon name="close" />
          Cerrar
        </button>
      }
    >
      <p className="person-activity-description">
        Últimos 7 días · Hora de Lima. Incluye acciones de {person.display_name}{" "}
        como actor o destinatario, en todas las áreas que puedes consultar.
      </p>
      <LoadState busy={list.busy} error={list.error} />
      {list.error && !list.denied && (
        <button
          className="secondary"
          onClick={() => {
            setSelection(undefined);
            list.reload();
          }}
        >
          Reintentar actividad
        </button>
      )}
      {list.data && !list.denied && (
        <>
          <ActivityTable
            events={list.data.results}
            personId={person.id}
            updating={list.busy || list.previous}
            selectedId={selected?.id}
            onDetail={(event) => setSelection(event.id)}
            preferenceIdentity={{
              userId: me.user.id,
              tableId: "person-activity",
              authorization: context,
            }}
          />
          {!list.data.results.length && (
            <p>
              No hay actividad de esta persona en los últimos 7 días dentro de
              las áreas autorizadas.
            </p>
          )}
          <Pagination
            page={page}
            data={list.data}
            updating={list.busy || list.previous}
            setPage={(next) => {
              setSelection(undefined);
              setPage(next);
            }}
          />
        </>
      )}
      {selected && (
        <ActivityDetail
          userContext
          event={selected}
          onClose={() => setSelection(undefined)}
        />
      )}
    </Modal>
  );
}
