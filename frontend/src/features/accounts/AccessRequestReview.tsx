import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { components } from "../../contract";
import {
  api,
  ApiError,
  errorOf,
  type Me,
  type Body,
} from "../../shared/api/accessClient";
import { useLoad } from "../../shared/hooks/useLoad";
import { Modal } from "../../shared/ui/Modal";
import { LoadState } from "../../shared/ui/feedback";
import { personalDate } from "../../shared/personalTime";
import { UiIcon } from "../../shared/ui/UiIcon";
import { accountsApi } from "./api";
import { accessRequestsApi } from "./accessRequestsApi";
import { InvitationAreas } from "./InvitationAreas";
import {
  InvitationAreaAccess,
  type InvitationAssignment,
} from "./InvitationAreaAccess";
import { InvitationReview } from "./InvitationReview";
import { InvitationDelivery } from "./InvitationDelivery";
import { areaPermissionOptions } from "./accessPresets";
import { accessPermissionKey } from "./organizationModel";
import { AccessRequestProgress } from "./AccessRequestProgress";
type Request = components["schemas"]["AdministrativeAccessRequest"];
type Options = components["schemas"]["UserInvitationOptions"];
type Decision =
  | { kind: "approve"; body: Body<"approveAccessRequest"> }
  | { kind: "reject"; body: Body<"rejectAccessRequest"> };
export function AccessRequestReview({
  id,
  context,
  me,
  onClose,
  onDenied,
  onChanged,
}: {
  id: string;
  context: string;
  me: Me;
  onClose: () => void;
  onDenied: () => void;
  onChanged: () => void;
}) {
  const loaded = useLoad(
    JSON.stringify(["access-request-detail", context, id]),
    (signal) => accessRequestsApi.get(id, signal),
  );
  const options = useLoad(
    JSON.stringify(["access-request-invitation-options", context, id]),
    accountsApi.invitationOptions,
  );
  const [working, setWorking] = useState(false);
  const [committed, setCommitted] =
    useState<components["schemas"]["AccessRequestDecisionResult"]>();
  const denied =
    [401, 403, 404].includes(loaded.status ?? 0) ||
    [401, 403, 404].includes(options.status ?? 0);
  useLayoutEffect(() => {
    if (denied) onDenied();
  }, [denied, onDenied]);
  const refresh = () => {
    loaded.reload();
    options.reload();
  };
  return (
    <Modal
      title="Revisar solicitud de acceso"
      icon="mail"
      className="access-request-modal"
      busy={working}
      onClose={onClose}
      closeLabel="Cerrar solicitud"
    >
      <LoadState busy={loaded.busy} error={loaded.error} />
      {committed && (
        <p role="status" className="notice">
          {committed.status === "approved"
            ? "Solicitud aprobada. Invitación solicitada; el envío y la activación se comprueban por separado."
            : "Solicitud rechazada. No se ha solicitado un correo de rechazo."}
        </p>
      )}
      {!working && (
        <button className="secondary access-request-refresh" onClick={refresh}>
          <UiIcon name="audit" />
          Actualizar revisión
        </button>
      )}
      {loaded.data && !denied && (
        <>
          <AccessRequestProgress request={loaded.data} />
          <section className="access-request-person">
            <h3>
              {loaded.data.first_name} {loaded.data.last_name}
            </h3>
            <p>{loaded.data.email}</p>
            <dl>
              <div>
                <dt>Solicitada</dt>
                <dd>{personalDate(loaded.data.created_at)}</dd>
              </div>
              <div>
                <dt>Correo confirmado</dt>
                <dd>{personalDate(loaded.data.verified_at)}</dd>
              </div>
              <div>
                <dt>Áreas solicitadas</dt>
                <dd>
                  {loaded.data.requested_areas
                    .map((area) => area.code)
                    .join(" · ")}
                </dd>
              </div>
            </dl>
            <h4>Motivo de la solicitud</h4>
            <p className="access-request-reason">{loaded.data.reason}</p>
          </section>
          {loaded.data.status === "pending_review" && !committed ? (
            <AccessRequestDecision
              key={`${id}:${loaded.data.revision}:${JSON.stringify(options.data)}`}
              request={loaded.data}
              options={options.data}
              optionsError={options.error}
              optionsBusy={options.busy}
              me={me}
              onBusy={setWorking}
              onDenied={onDenied}
              onRefresh={refresh}
              onCommitted={(value) => {
                setWorking(false);
                setCommitted(value);
                loaded.reload();
                onChanged();
              }}
            />
          ) : (
            <AccessRequestOutcome request={loaded.data} />
          )}
        </>
      )}
    </Modal>
  );
}
function AccessRequestOutcome({ request }: { request: Request }) {
  const invitation = request.account?.invitation;
  return (
    <section className="access-request-outcome">
      <h3>
        {request.status === "approved"
          ? "Solicitud aprobada"
          : request.status === "rejected"
            ? "Solicitud rechazada"
            : "Decisión registrada"}
      </h3>
      {request.decided_at && (
        <p>Decisión: {personalDate(request.decided_at)}</p>
      )}
      {request.status === "approved" && (
        <p>
          Áreas aprobadas:{" "}
          {request.approved_areas.map((area) => area.code).join(" · ")}
        </p>
      )}
      {request.decision_reason && (
        <p>Motivo interno: {request.decision_reason}</p>
      )}
      {invitation && (
        <>
          <p>
            {
              {
                pending: "Activación pendiente de aceptación",
                expired: "La invitación de activación ha vencido",
                activated:
                  "Activación acreditada por aceptación de la invitación",
                unavailable: "Aceptación de la invitación no acreditada",
              }[invitation.state]
            }
          </p>
          {invitation.state === "activated" && invitation.activated_at && (
            <p>Activación: {personalDate(invitation.activated_at)}</p>
          )}
          <InvitationDelivery delivery={invitation.delivery} />
        </>
      )}
    </section>
  );
}
function AccessRequestDecision({
  request,
  options,
  optionsError,
  optionsBusy,
  onBusy,
  onDenied,
  onRefresh,
  onCommitted,
}: {
  request: Request;
  options?: Options;
  optionsError: string;
  optionsBusy: boolean;
  me: Me;
  onBusy: (value: boolean) => void;
  onDenied: () => void;
  onRefresh: () => void;
  onCommitted: (
    value: components["schemas"]["AccessRequestDecisionResult"],
  ) => void;
}) {
  const [assignments, setAssignments] = useState<InvitationAssignment[]>([]);
  const [reviewed, setReviewed] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const [uncertain, setUncertain] = useState<Decision>();
  const [conflict, setConflict] = useState(false);
  const [preflightFailure, setPreflightFailure] = useState<Decision["kind"]>();
  const [readMessage, setReadMessage] = useState("");
  const lock = useRef(false);
  const controller = useRef(new AbortController());
  const generation = api.sessionGeneration();
  const intent = useRef<{ key: string; id: string } | undefined>(undefined);
  const reasonId = useId();
  useEffect(() => {
    controller.current = new AbortController();
    const cancellation = controller.current;
    return () => cancellation.abort();
  }, []);
  const areas =
    options?.areas.filter((area) =>
      request.requested_areas.some((original) => original.id === area.area.id),
    ) ?? [];
  const locked = working || !!uncertain || conflict;
  function update(next: InvitationAssignment[]) {
    setAssignments(next);
    setReviewed(false);
    setError("");
  }
  async function retryRead() {
    if (lock.current || !preflightFailure) return;
    const signal = AbortSignal.any([
      controller.current.signal,
      api.sessionSignal(),
    ]);
    lock.current = true;
    setWorking(true);
    onBusy(true);
    setReadMessage("");
    try {
      const fresh = await accessRequestsApi.get(request.id, signal);
      if (preflightFailure === "approve")
        await accountsApi.invitationOptions(signal);
      if (signal.aborted || generation !== api.sessionGeneration()) return;
      if (
        fresh.revision !== request.revision ||
        fresh.status !== "pending_review"
      ) {
        setConflict(true);
        setError(
          "La solicitud cambió. Actualiza la revisión antes de decidir.",
        );
      } else {
        setPreflightFailure(undefined);
        setError("");
        setReadMessage(
          "Lectura comprobada. Revisa tu propuesta y pulsa la acción que quieras realizar.",
        );
      }
    } catch (failure) {
      if (signal.aborted || generation !== api.sessionGeneration()) return;
      if (
        failure instanceof ApiError &&
        [401, 403, 404].includes(failure.status) &&
        failure.code !== "csrf_failed"
      )
        onDenied();
      else setError(errorOf(failure));
    } finally {
      if (!signal.aborted && generation === api.sessionGeneration()) {
        lock.current = false;
        setWorking(false);
        onBusy(false);
      }
    }
  }
  async function decide(kind: Decision["kind"]) {
    if (lock.current || conflict) return;
    if (uncertain && uncertain.kind !== kind) return;
    setError("");
    setReadMessage("");
    setPreflightFailure(undefined);
    let decision: Decision;
    if (uncertain) decision = uncertain;
    else {
      if (
        kind === "approve" &&
        (!options ||
          optionsError ||
          optionsBusy ||
          !assignments.length ||
          assignments.some((area) => !area.role) ||
          !reviewed)
      ) {
        setError(
          "Selecciona las áreas, sus roles y permisos, y revisa el acceso antes de aprobar.",
        );
        return;
      }
      if (
        assignments.reduce(
          (total, area) => total + area.permissions.length,
          0,
        ) > 500
      ) {
        setError("La propuesta admite como máximo 500 permisos.");
        return;
      }
      const proposal =
        kind === "approve"
          ? {
              expected_revision: request.revision,
              reason: reason.trim(),
              area_assignments: assignments.map((area) => ({
                ...area,
                role: area.role!,
              })),
            }
          : { expected_revision: request.revision, reason: reason.trim() };
      const key = JSON.stringify([kind, proposal]);
      if (intent.current?.key !== key)
        intent.current = { key, id: crypto.randomUUID() };
      decision =
        kind === "approve"
          ? {
              kind,
              body: {
                ...(proposal as Omit<
                  Body<"approveAccessRequest">,
                  "request_id"
                >),
                request_id: intent.current.id,
              },
            }
          : {
              kind,
              body: {
                expected_revision: request.revision,
                reason: reason.trim(),
                request_id: intent.current.id,
              },
            };
    }
    if (
      new TextEncoder().encode(JSON.stringify(decision.body)).byteLength >
      (decision.kind === "approve" ? 128 * 1024 : 8192)
    ) {
      setError(
        "La propuesta supera el tamaño admitido. Reduce la selección antes de aprobar.",
      );
      return;
    }
    const signal = AbortSignal.any([
      controller.current.signal,
      api.sessionSignal(),
    ]);
    const live = () =>
      !signal.aborted && generation === api.sessionGeneration();
    lock.current = true;
    setWorking(true);
    onBusy(true);
    let postStarted = false;
    try {
      const fresh = await accessRequestsApi.get(request.id, signal);
      if (
        !uncertain &&
        (fresh.revision !== request.revision ||
          fresh.status !== "pending_review")
      )
        throw new ApiError(409, "conflict");
      if (decision.kind === "approve") {
        const current = await accountsApi.invitationOptions(signal);
        for (const assignment of decision.body.area_assignments) {
          const area = current.areas.find(
            (area) => area.area.id === assignment.area_id,
          );
          if (
            !fresh.requested_areas.some(
              (area) => area.id === assignment.area_id,
            ) ||
            !area ||
            !current.role_templates.some(
              (template) => template.role === assignment.role,
            )
          )
            throw new ApiError(409, "conflict");
          const permissions = areaPermissionOptions(area);
          if (
            assignment.permissions.some(
              (permission) =>
                !permissions.some(
                  (available) =>
                    accessPermissionKey(available) ===
                      accessPermissionKey(permission) &&
                    (!permission.delegable || available.delegable),
                ),
            )
          )
            throw new ApiError(409, "conflict");
        }
      }
      postStarted = true;
      const result =
        decision.kind === "approve"
          ? await accessRequestsApi.approve(request.id, decision.body, signal)
          : await accessRequestsApi.reject(request.id, decision.body, signal);
      if (live()) onCommitted(result);
    } catch (failure) {
      if (!live()) return;
      if (
        failure instanceof ApiError &&
        [401, 403, 404].includes(failure.status) &&
        failure.code !== "csrf_failed"
      ) {
        onDenied();
        return;
      }
      if (failure instanceof ApiError && failure.status === 409) {
        setConflict(true);
        setUncertain(undefined);
        setError(
          "La solicitud o las opciones cambiaron, o ya existe una cuenta para ese correo. Actualiza la revisión antes de decidir.",
        );
      } else if (
        !(failure instanceof ApiError) ||
        failure.status >= 500 ||
        failure.transport
      ) {
        if (!postStarted && !uncertain) {
          setPreflightFailure(kind);
          setError(
            "No pudimos comprobar la lectura previa. Tu propuesta sigue editable y no se ha enviado una decisión.",
          );
          return;
        }
        setUncertain(decision);
        setError(
          "No se pudo confirmar el resultado. Puedes reintentar la misma decisión; se conservará su identificador para evitar duplicados.",
        );
      } else setError(errorOf(failure));
    } finally {
      if (live()) {
        lock.current = false;
        setWorking(false);
        onBusy(false);
      }
    }
  }
  const selected = assignments.map((area) => area.area_id);
  return (
    <section className="access-request-decision">
      <h3>Decidir el acceso</h3>
      {optionsBusy && (
        <p role="status">Consultando roles y permisos autorizados…</p>
      )}
      {optionsError && (
        <p role="alert">
          No pudimos consultar las opciones de invitación. Actualiza la revisión
          para aprobar.
        </p>
      )}
      <fieldset disabled={locked || optionsBusy || !!optionsError}>
        <InvitationAreas
          areas={areas}
          selected={selected}
          error=""
          onChange={(ids) =>
            update(
              ids.map(
                (area_id) =>
                  assignments.find((area) => area.area_id === area_id) ?? {
                    area_id,
                    permissions: [],
                  },
              ),
            )
          }
        />
        {assignments.map((value) => {
          const area = areas.find((area) => area.area.id === value.area_id);
          return area && options ? (
            <InvitationAreaAccess
              key={value.area_id}
              area={area}
              templates={options.role_templates}
              value={value}
              onChange={(next) =>
                update(
                  assignments.map((area) =>
                    area.area_id === next.area_id ? next : area,
                  ),
                )
              }
            />
          ) : null;
        })}
        <InvitationReview areas={areas} assignments={assignments} />
        <p>
          Áreas solicitadas:{" "}
          {request.requested_areas.map((area) => area.code).join(" · ")}
        </p>
        <p>
          Áreas propuestas:{" "}
          {request.requested_areas
            .filter((area) => selected.includes(area.id))
            .map((area) => area.code)
            .join(" · ") || "Ninguna"}
        </p>
        <p>
          Áreas sin aprobar:{" "}
          {request.requested_areas
            .filter((area) => !selected.includes(area.id))
            .map((area) => area.code)
            .join(" · ") || "Ninguna"}
        </p>
        <label className="check">
          <input
            type="checkbox"
            checked={reviewed}
            onChange={(event) => setReviewed(event.target.checked)}
          />
          He revisado las áreas, los roles y los permisos propuestos.
        </label>
      </fieldset>
      <div className="field">
        <label htmlFor={reasonId}>
          Motivo de la decisión (opcional, interno)
        </label>
        <textarea
          id={reasonId}
          maxLength={500}
          rows={3}
          disabled={locked}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </div>
      {error && <p role="alert">{error}</p>}
      {readMessage && <p role="status">{readMessage}</p>}
      {preflightFailure && !uncertain && (
        <button
          type="button"
          className="secondary"
          disabled={working}
          onClick={() => void retryRead()}
        >
          Reintentar lectura
        </button>
      )}
      {conflict && (
        <button className="secondary" onClick={onRefresh}>
          Actualizar revisión antes de decidir
        </button>
      )}
      <div className="access-request-decision-actions">
        <button
          type="button"
          className="access-request-approve"
          disabled={
            working ||
            conflict ||
            (uncertain && uncertain.kind !== "approve") ||
            (!uncertain && (optionsBusy || !!optionsError || !options))
              ? true
              : undefined
          }
          onClick={() => void decide("approve")}
        >
          <UiIcon name="mail" />
          {uncertain?.kind === "approve"
            ? "Reintentar aprobación"
            : "Aprobar e invitar"}
        </button>
        <button
          type="button"
          className="secondary"
          disabled={
            working || conflict || !!(uncertain && uncertain.kind !== "reject")
          }
          onClick={() => void decide("reject")}
        >
          <UiIcon name="close" />
          {uncertain?.kind === "reject"
            ? "Reintentar rechazo"
            : "Rechazar solicitud"}
        </button>
      </div>
      <p className="muted">
        Aprobar solicita una única invitación de activación. Rechazar no envía
        un correo. Ninguna decisión inicia sesión por la persona.
      </p>
    </section>
  );
}
