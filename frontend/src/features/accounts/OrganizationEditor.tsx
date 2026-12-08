import { useEffect, useRef, useState } from "react";
import {
  api,
  ApiError,
  errorOf,
  type Me,
  type User,
} from "../../shared/api/accessClient";
import { can, permissionsKey } from "../../shared/access/permissions";
import { configurationCopy } from "../../shared/access/configurationCopy";
import { LoadState } from "../../shared/ui/feedback";
import { Form, Field, Select } from "../../shared/ui/forms";
import { AccountOrganizationProposal } from "./AccountOrganizationProposal";
import { UiIcon } from "../../shared/ui/UiIcon";
import { useLoad } from "../../shared/hooks/useLoad";
import { accountsApi } from "./api";
import type {
  AccessManagement,
  AccessPreview,
  AccessProposal,
} from "./organizationModel";
import { OrganizationProposal } from "./OrganizationProposal";
import { OrganizationReview } from "./OrganizationReview";
import { ArchiveAccountForm } from "./ArchiveAccountForm";
export function OrganizationEditor(
  props: Parameters<typeof OrganizationEditorContext>[0],
) {
  const key = JSON.stringify([
    props.me.user.id,
    props.user.id,
    api.sessionGeneration(),
    permissionsKey(props.me),
    props.me.configuration,
    props.purpose,
    props.archiveOnly,
  ]);
  return <OrganizationEditorContext key={key} {...props} />;
}
function OrganizationEditorContext({
  me,
  user,
  onDirty,
  onBusy,
  onSaved,
  onDenied,
  archiveOnly = false,
  onCancelArchive,
  purpose = "permissions",
}: {
  me: Me;
  user: User;
  onDirty: (dirty: boolean) => void;
  onBusy: (busy: boolean) => void;
  onSaved: (user: User, message?: string) => Promise<void>;
  onDenied: () => void;
  archiveOnly?: boolean;
  onCancelArchive?: () => void;
  purpose?: "organization" | "permissions";
}) {
  const [areaId, setAreaId] = useState<string>();
  const [pendingArea, setPendingArea] = useState<string>();
  const [dirty, setDirty] = useState(false);
  const [working, setWorking] = useState(false);
  const readAccess =
    can(me, "capabilities.read", user.scope_id) ||
    (me.configuration?.contexts.some(
      (context) =>
        user.area_memberships?.some(
          (member) => member.area.id === context.area.id,
        ) && can(me, "capabilities.read", context.scope_id),
    ) ??
      false);
  const context = JSON.stringify([
    me.user.id,
    user.id,
    api.sessionGeneration(),
    permissionsKey(me),
    purpose,
    archiveOnly,
    areaId,
  ]);
  const management = useLoad(
    JSON.stringify(["user-access-management", context]),
    (signal) =>
      user.id !== me.user.id &&
      (purpose !== "permissions" || archiveOnly || readAccess)
        ? accountsApi.accessManagement(
            user.id,
            signal,
            purpose === "permissions" ? areaId : undefined,
          )
        : Promise.resolve(undefined),
  );
  if (!archiveOnly && purpose === "permissions" && !readAccess)
    return (
      <p role="status">
        No tienes permiso para consultar los accesos de esta persona.
      </p>
    );
  if (user.id === me.user.id)
    return (
      <p>
        La gestión organizativa de tu propia cuenta no está disponible desde
        aquí.
      </p>
    );
  return (
    <section className="organization-editor">
      {purpose === "permissions" && !archiveOnly && management.data && (
        <>
          <Select
            name="access_area"
            label="Área de roles y permisos"
            value={
              areaId ??
              management.data.access_area?.id ??
              management.data.primary_area?.id ??
              ""
            }
            required={false}
            onChange={(next) => {
              if (working) return;
              if (dirty) setPendingArea(next);
              else setAreaId(next);
            }}
          >
            {management.data.memberships
              .filter((member) =>
                management.data!.manageable_areas.some(
                  (option) => option.area.id === member.area.id,
                ),
              )
              .map((member) => (
                <option key={member.area.id} value={member.area.id}>
                  {member.area.code}
                </option>
              ))}
          </Select>
          {pendingArea && (
            <div className="notice" role="alert">
              <p>Cambiar de área descartará la propuesta pendiente.</p>
              <button
                type="button"
                className="secondary"
                disabled={working}
                onClick={() => {
                  onDirty(false);
                  setDirty(false);
                  setAreaId(pendingArea);
                  setPendingArea(undefined);
                }}
              >
                Descartar y cambiar de área
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => setPendingArea(undefined)}
              >
                Seguir editando
              </button>
            </div>
          )}
        </>
      )}
      <LoadState busy={management.busy} error={management.error} />
      {management.error && (
        <button className="secondary" onClick={management.reload}>
          Reintentar gestión de acceso
        </button>
      )}
      {management.data &&
        management.data.user_id === user.id &&
        !management.busy && (
          <OrganizationWorkflow
            key={`${context}:${management.data.revision}`}
            me={me}
            user={user}
            management={management.data}
            onDirty={(value) => {
              setDirty(value);
              onDirty(value);
            }}
            onBusy={(value) => {
              setWorking(value);
              onBusy(value);
            }}
            onSaved={async (updated, message) => {
              if (message) await onSaved(updated, message);
              else await onSaved(updated);
              management.reload();
            }}
            onDenied={onDenied}
            reload={management.reload}
            archiveOnly={archiveOnly}
            onCancelArchive={onCancelArchive}
            purpose={purpose}
          />
        )}
      {management.data && management.data.user_id !== user.id && (
        <p role="alert">
          No se pudo validar la cuenta de esta respuesta. Vuelve a consultar el
          usuario.
        </p>
      )}
    </section>
  );
}
function OrganizationWorkflow({
  me,
  user,
  management,
  onDirty,
  onBusy,
  onSaved,
  onDenied,
  reload,
  archiveOnly,
  onCancelArchive,
  purpose,
}: {
  me: Me;
  user: User;
  management: AccessManagement;
  onDirty: (dirty: boolean) => void;
  onBusy: (busy: boolean) => void;
  onSaved: (user: User, message?: string) => Promise<void>;
  onDenied: () => void;
  reload: () => void;
  archiveOnly: boolean;
  onCancelArchive?: () => void;
  purpose: "organization" | "permissions";
}) {
  const [draft, setDraft] = useState<AccessProposal>();
  const [review, setReview] = useState<AccessPreview>();
  const [archiving, setArchiving] = useState(
    archiveOnly &&
      management.available_actions.includes("archive") &&
      !user.archived_at,
  );
  const [busy, setBusy] = useState(false);
  const [requiresRefresh, setRequiresRefresh] = useState(false);
  const [problem, setProblem] = useState("");
  const markDirty = (value: boolean) => {
    onDirty(value);
  };
  const [version, setVersion] = useState(0);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  async function perform(
    work: (current: () => boolean) => Promise<void>,
    mutation = false,
  ) {
    if (busy) return;
    const generation = api.sessionGeneration();
    const current = () =>
      live.current && generation === api.sessionGeneration();
    setProblem("");
    setBusy(true);
    onBusy(true);
    try {
      await work(current);
    } catch (error) {
      if (!current()) return;
      if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
        markDirty(false);
        onDenied();
        return;
      }
      if (
        error instanceof ApiError &&
        error.code === "area_assignment_conflict"
      ) {
        setReview(undefined);
        setProblem(
          "Antes de asignar ese rol, retira las asignaciones de equipo incompatibles desde su gestión.",
        );
      } else if (
        error instanceof ApiError &&
        error.code === "last_administrator"
      ) {
        setReview(undefined);
        setProblem(
          "Debe conservarse al menos una cuenta con administración activa en esta área. Asigna un administrador autorizado antes de retirar ese acceso.",
        );
      } else if (
        error instanceof ApiError &&
        error.code === "permission_catalog_changed"
      ) {
        setReview(undefined);
        setRequiresRefresh(true);
        setProblem(
          "Los permisos disponibles cambiaron. Actualiza el estado y revisa de nuevo antes de guardar.",
        );
      } else if (error instanceof ApiError && error.status === 409) {
        setReview(undefined);
        setRequiresRefresh(true);
        setProblem(
          `El estado cambió o no permite la operación. ${errorOf(error)} Actualiza los datos y vuelve a revisar la propuesta antes de confirmar.`,
        );
      } else if (
        mutation &&
        !(error instanceof ApiError && error.status === 400)
      ) {
        setReview(undefined);
        setRequiresRefresh(true);
        setProblem(
          `${errorOf(error)} Actualiza el estado antes de repetir; la solicitud pudo haberse aplicado.`,
        );
      } else setProblem(errorOf(error));
    } finally {
      if (current()) setBusy(false);
      if (generation === api.sessionGeneration()) onBusy(false);
    }
  }
  const reset = () => {
    setDraft(undefined);
    setReview(undefined);
    setVersion((value) => value + 1);
    markDirty(false);
  };
  const actions = management.available_actions;
  const Proposal =
    purpose === "organization"
      ? AccountOrganizationProposal
      : OrganizationProposal;
  return (
    <>
      {management.blockers
        .filter(
          (blocker) =>
            !blocker.code.startsWith("move_") ||
            (purpose === "organization" &&
              draft &&
              "area_id" in draft &&
              draft.area_id !== management.primary_area?.id),
        )
        .map((blocker, index) => (
          <p className="notice error" key={`${blocker.code}-${index}`}>
            {blocker.message}
          </p>
        ))}
      {problem && (
        <p className="notice error" role="alert">
          {problem}
        </p>
      )}
      {requiresRefresh && (
        <button
          className="secondary"
          disabled={busy}
          onClick={() => {
            markDirty(false);
            reload();
          }}
        >
          <UiIcon name="eye" /> Actualizar estado antes de continuar
        </button>
      )}
      {archiveOnly && (!actions.includes("archive") || user.archived_at) && (
        <p role="status">
          No está autorizado eliminar esta cuenta en su estado actual. Revisa
          las restricciones indicadas.
        </p>
      )}
      {!requiresRefresh &&
      archiving &&
      actions.includes("archive") &&
      !user.archived_at ? (
        <ArchiveAccountForm
          busy={busy}
          onCancel={() => {
            setArchiving(false);
            markDirty(false);
            onCancelArchive?.();
          }}
          onDirty={markDirty}
          onSubmit={() =>
            perform(async (current) => {
              const saved = await accountsApi.archive(user.id, {
                expected_revision: management.revision,
              });
              if (!current()) return;
              markDirty(false);
              await onSaved(saved);
            }, true)
          }
        />
      ) : !archiveOnly && !requiresRefresh && review && draft ? (
        <OrganizationReview
          management={management}
          me={me}
          proposal={draft}
          preview={review}
          busy={busy}
          uncertain={requiresRefresh}
          purpose={purpose}
          onBack={() => setReview(undefined)}
          onConfirm={() =>
            perform(async (current) => {
              const saved = await accountsApi.confirmAccess(user.id, {
                ...draft,
                plan_hash: review.plan_hash,
              });
              if (!current()) return;
              markDirty(false);
              if (saved.user.status === "pending")
                await onSaved(
                  saved.user,
                  configurationCopy.permissions.pendingInvitation,
                );
              else await onSaved(saved.user);
            }, true)
          }
        />
      ) : !archiveOnly &&
        !requiresRefresh &&
        (purpose === "permissions" || actions.includes("preview")) ? (
        <>
          <Proposal
            key={version}
            management={management}
            user={user}
            busy={busy}
            initial={draft}
            onDirty={markDirty}
            onDiscard={actions.includes("preview") ? reset : undefined}
            onPreview={(proposal) =>
              perform(async (current) => {
                const preview = await accountsApi.previewAccess(
                  user.id,
                  proposal,
                );
                if (!current()) return;
                setDraft(proposal);
                setReview(preview);
                markDirty(true);
              })
            }
          />
        </>
      ) : (
        !archiveOnly &&
        !requiresRefresh && (
          <p className="muted">
            No hay cambios de área, rol o permisos disponibles para esta cuenta.
          </p>
        )
      )}
      {!archiveOnly &&
        !archiving &&
        !review &&
        actions.includes("reactivate") &&
        !!user.archived_at && (
          <Form
            text="Restaurar por invitación"
            success={false}
            disabled={busy || requiresRefresh}
            submit={(values) =>
              perform(async (current) => {
                const saved = await accountsApi.userAction(
                  user.id,
                  "reactivate",
                  { reason: values.reason.trim() },
                );
                if (!current()) return;
                markDirty(false);
                if (saved) await onSaved(saved);
                else reload();
              }, true)
            }
          >
            <p>
              Se restaurará como pendiente mediante una nueva invitación. Los
              permisos, sesiones y enlaces anteriores no se recuperan.
            </p>
            <Field
              name="reason"
              label="Motivo de restauración"
              maxLength={500}
              onChange={() => markDirty(true)}
            />
            <label className="check">
              <input
                type="checkbox"
                required
                onChange={() => markDirty(true)}
              />
              Confirmo la restauración por invitación.
            </label>
          </Form>
        )}
    </>
  );
}
