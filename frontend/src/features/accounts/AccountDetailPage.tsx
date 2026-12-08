import { useEffect, useState } from "react";
import { useBlocker } from "react-router";
import { UserStatusBadge } from "../../shared/ui/SemanticBadge";
import { IdentityAvatar } from "../../shared/ui/IdentityAvatar";
import { UiIcon } from "../../shared/ui/UiIcon";
import { UserAreaSummary } from "../../shared/ui/UserAreas";
import { accountsApi } from "./api";
import { api, type Me, type User } from "../../shared/api/accessClient";
import { can, permissionsKey } from "../../shared/access/permissions";
import { LoadState, Notice } from "../../shared/ui/feedback";
import { useLoad } from "../../shared/hooks/useLoad";
import { Modal } from "../../shared/ui/Modal";
import "../../shared/ui/UserModal.css";
import { AccountEditor } from "./AccountEditor";
import { AccountAccessActions } from "./AccountAccessActions";
import { OrganizationEditor } from "./OrganizationEditor";
import { AccessHelp } from "../../shared/ui/AccessHelp";
import { configurationAreaAdmin } from "../../shared/access/configuration";
import { SupervisorAssignmentEditor } from "./SupervisorAssignmentEditor";
import type {
  AccountModalMode,
  AccountPermissionsRenderer,
} from "./interactionTypes";

export function AccountDetailPage({
  me,
  id,
  navigate,
  refresh,
  startEditing = false,
  onChanged = () => {},
  startMode,
  renderPermissionsPanel,
  notifyOperation,
}: {
  me: Me;
  id: string;
  navigate: (p: string) => void;
  refresh: () => Promise<void>;
  startEditing?: boolean;
  onChanged?: (user?: User) => void;
  startMode?: AccountModalMode;
  renderPermissionsPanel?: AccountPermissionsRenderer;
  notifyOperation?: (message: string) => Promise<void>;
}) {
  const detail = useLoad(
    JSON.stringify([
      "account",
      me.user.id,
      api.sessionGeneration(),
      id,
      permissionsKey(me),
    ]),
    (signal) => accountsApi.user(id, signal),
  );
  const [saved, setSaved] = useState<User>();
  const [denied, setDenied] = useState(false);
  const user = detail.error || denied ? undefined : (saved ?? detail.data);
  const [mode, setMode] = useState<AccountModalMode>(
    startMode ?? (startEditing ? "edit" : "view"),
  );
  const [editing, setEditing] = useState(mode === "edit");
  const [editSection, setEditSection] = useState<"personal" | "organization">(
    "personal",
  );
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [assignmentDirty, setAssignmentDirty] = useState(false);
  const [accessDirty, setAccessDirty] = useState(false);
  const [notice, setNotice] = useState("");
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      (dirty || busy) &&
      (currentLocation.pathname !== nextLocation.pathname ||
        currentLocation.search !== nextLocation.search),
  );
  useEffect(() => {
    if (!dirty && !busy) return;
    const unload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", unload);
    return () => window.removeEventListener("beforeunload", unload);
  }, [dirty, busy]);
  const onDenied = () => {
    setDenied(true);
    setBusy(false);
    setDirty(false);
    setNotice(
      "El acceso a esta cuenta cambió. Cierra y vuelve a consultar el directorio.",
    );
    onChanged();
  };
  async function changed(updated?: User) {
    if (updated) {
      setSaved(updated);
      setEditing(false);
      if (mode !== "permissions") setMode("view");
    } else {
      setSaved(undefined);
      detail.reload();
    }
    onChanged(updated);
    try {
      await refresh();
      setNotice("Cambios guardados.");
    } catch {
      setNotice(
        "Los cambios se guardaron, pero no pudimos actualizar la información. Recarga la vista; no repitas la operación.",
      );
    }
  }
  const close = () => {
    if (!busy) navigate("/users");
  };
  const editable =
    user &&
    !user.archived_at &&
    id !== me.user.id &&
    can(me, "accounts.update", user.scope_id);
  const organizationEditable =
    !!user &&
    id !== me.user.id &&
    configurationAreaAdmin(me, user.scope_id) &&
    (can(me, "accounts.update", user.scope_id) ||
      (!!user.archived_at && can(me, "accounts.reactivate", user.scope_id)));
  const organization =
    editing && editSection === "organization" && user && organizationEditable;
  return (
    <Modal
      className={`user-context-modal${mode === "permissions" ? " user-permissions-modal" : ""}`}
      icon={
        mode === "archive"
          ? "trash"
          : mode === "permissions"
            ? "shield"
            : "users"
      }
      closeLabel="Cerrar usuario"
      title={
        mode === "archive"
          ? "Eliminar usuario"
          : mode === "permissions"
            ? "Roles y permisos"
            : editing && (editable || organization)
              ? "Editar usuario"
              : "Detalle de usuario"
      }
      onClose={close}
      busy={busy}
      footer={
        <button className="secondary" disabled={busy} onClick={close}>
          <UiIcon name="close" />
          {editing || mode === "archive" ? "Cancelar" : "Cerrar"}
        </button>
      }
    >
      <div className="account-modal-feedback" role="status">
        <Notice message={notice} />
      </div>
      <LoadState busy={detail.busy} error={detail.error} />
      {detail.error && (
        <button className="secondary" onClick={detail.reload}>
          Reintentar detalle
        </button>
      )}
      {blocker.state === "blocked" && (
        <section className="notice" role="alert">
          <p>
            {busy
              ? "Espera a que termine la operación antes de salir."
              : "Tienes cambios sin guardar. ¿Quieres conservar la edición o descartarla?"}
          </p>
          <div className="account-modal-actions">
            <button onClick={() => blocker.reset()}>Seguir aquí</button>
            {!busy && (
              <button className="secondary" onClick={() => blocker.proceed()}>
                Descartar cambios y salir
              </button>
            )}
          </div>
        </section>
      )}
      {user && (
        <>
          {mode === "permissions" && (
            <div className="account-modal-tools">
              <span>Permisos asignados a esta persona</span>
              <AccessHelp inline />
            </div>
          )}
          <section className="account-identity">
            <IdentityAvatar
              userId={user.id}
              name={user.display_name}
              photoUrl={user.photo_url}
              updatedAt={user.photo_updated_at}
            />
            <div>
              <h3>{user.display_name}</h3>
              <p>{user.email}</p>
              <UserStatusBadge status={user.status} />
            </div>
          </section>
          {editing && mode === "edit" && (
            <div
              className="account-edit-sections"
              role="group"
              aria-label="Secciones de edición"
            >
              <button
                className="secondary"
                disabled={busy || dirty || !editable}
                aria-pressed={editSection === "personal"}
                onClick={() => setEditSection("personal")}
              >
                <UiIcon name="user" /> Datos personales
              </button>
              {organizationEditable && (
                <button
                  className="secondary"
                  disabled={busy || dirty}
                  aria-pressed={editSection === "organization"}
                  onClick={() => setEditSection("organization")}
                >
                  <UiIcon name="users" /> Área principal
                </button>
              )}
            </div>
          )}
          {mode === "archive" ? (
            <OrganizationEditor
              purpose="organization"
              archiveOnly
              onCancelArchive={() => {
                setMode("view");
                setEditing(false);
                setDirty(false);
              }}
              me={me}
              user={user}
              onDirty={setDirty}
              onBusy={setBusy}
              onDenied={onDenied}
              onSaved={async (updated) => {
                await changed(updated);
                setNotice(
                  "Usuario retirado del directorio habitual. El historial se conserva.",
                );
              }}
            />
          ) : mode === "permissions" && renderPermissionsPanel ? (
            renderPermissionsPanel({
              user,
              onBusy: setBusy,
              onDirty: setDirty,
              onDenied,
              onMessage: setNotice,
              onChanged: async (updated) => {
                if (updated) setSaved(updated);
                else detail.reload();
                onChanged(updated);
                await refresh();
              },
            })
          ) : organization ? (
            <OrganizationEditor
              purpose="organization"
              me={me}
              user={user}
              onDirty={setDirty}
              onBusy={setBusy}
              onDenied={onDenied}
              onSaved={async (updated, message) => {
                await changed(updated);
                if (message) setNotice(message);
                else if (updated.archived_at)
                  setNotice(
                    "Usuario retirado del directorio habitual. El historial se conserva.",
                  );
              }}
            />
          ) : editing && editable ? (
            <AccountEditor
              user={user}
              onDirty={setDirty}
              onBusy={setBusy}
              onSaved={changed}
              onDenied={onDenied}
            />
          ) : (
            <>
              <dl className="account-data">
                <div>
                  <dt>Nombres</dt>
                  <dd>{user.first_name?.trim() || "Sin completar"}</dd>
                </div>
                <div>
                  <dt>Apellidos</dt>
                  <dd>{user.last_name?.trim() || "Sin completar"}</dd>
                </div>
                <div>
                  <dt>Correo</dt>
                  <dd>{user.email}</dd>
                </div>
                <div>
                  <dt>Área y rol</dt>
                  <dd>
                    <UserAreaSummary user={user} />
                  </dd>
                </div>
              </dl>
              <div className="account-modal-actions">
                {editable && (
                  <button
                    className="secondary account-edit-button account-edit-action"
                    disabled={busy || dirty}
                    onClick={() => {
                      setMode("edit");
                      setEditSection("personal");
                      setEditing(true);
                    }}
                  >
                    <UiIcon name="edit" />
                    Editar datos personales
                  </button>
                )}
                {organizationEditable && (
                  <button
                    className="secondary account-edit-button account-permissions-action"
                    disabled={busy || dirty}
                    onClick={() => {
                      setMode("edit");
                      setEditSection("organization");
                      setEditing(true);
                    }}
                  >
                    <UiIcon name="users" /> Gestionar área principal
                  </button>
                )}
                {id === me.user.id && (
                  <button
                    className="secondary"
                    onClick={() => navigate("/profile")}
                  >
                    Ir a Mi perfil
                  </button>
                )}
              </div>
            </>
          )}
          {!editing && mode === "view" && !user.archived_at && (
            <SupervisorAssignmentEditor
              me={me}
              user={user}
              busy={busy || accessDirty}
              onDirty={(value) => {
                setAssignmentDirty(value);
                setDirty(value);
              }}
              onBusy={setBusy}
              onDenied={onDenied}
              onSaved={() => changed()}
            />
          )}
          {!editing && mode === "view" && !user.archived_at && (
            <AccountAccessActions
              notifyOperation={notifyOperation}
              me={me}
              user={user}
              busy={busy || assignmentDirty}
              onDirty={(value) => {
                setAccessDirty(value);
                setDirty(value);
              }}
              onBusy={setBusy}
              changed={changed}
              onDenied={onDenied}
            />
          )}
        </>
      )}
    </Modal>
  );
}
