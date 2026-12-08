import "../../shared/ui/ConfigurationActions.css";
import { useState } from "react";
import type { components } from "../../contract";
import {
  api,
  errorOf,
  type Me,
  type User,
} from "../../shared/api/accessClient";
import {
  can,
  scopes,
  scopeLabel,
  labels,
} from "../../shared/access/permissions";
import { Modal } from "../../shared/ui/Modal";
import { personalDate } from "../../shared/personalTime";
import { accountsApi } from "./api";
import { UiIcon } from "../../shared/ui/UiIcon";

export function AccountReviewTools({
  me,
  users,
  busy,
  onCompleted,
}: {
  me: Me;
  users: User[];
  busy: boolean;
  onCompleted: (message: string) => Promise<void>;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [scope, setScope] = useState("");
  const [comparison, setComparison] =
    useState<components["schemas"]["UserAccessComparison"]>();
  const [preview, setPreview] =
    useState<components["schemas"]["UserSessionsBatchPreview"]>();
  const [confirmed, setConfirmed] = useState(false);
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState("");
  const eligible = users.filter(
    (user) =>
      user.id !== me.user.id &&
      !user.archived_at &&
      (can(me, "capabilities.read", user.scope_id) ||
        can(me, "accounts.sessions.revoke", user.scope_id)),
  );
  const choices = scopes(me, "capabilities.read");
  const canRevoke =
    selected.length > 0 &&
    selected.every((id) => {
      const user = eligible.find((row) => row.id === id);
      return user && can(me, "accounts.sessions.revoke", user.scope_id);
    });
  async function review(kind: "compare" | "revoke") {
    if (writing || busy) return;
    setWriting(true);
    setError("");
    setComparison(undefined);
    setPreview(undefined);
    setConfirmed(false);
    const generation = api.sessionGeneration();
    try {
      if (kind === "compare") {
        const result = await accountsApi.compareAccess(
          selected[0],
          selected[1],
          scope,
        );
        if (generation === api.sessionGeneration()) setComparison(result);
      } else {
        const result = await accountsApi.previewSessionsBatch({
          action: "revoke_sessions",
          user_ids: selected,
        });
        if (generation === api.sessionGeneration()) setPreview(result);
      }
    } catch (reason) {
      if (generation === api.sessionGeneration()) setError(errorOf(reason));
    } finally {
      if (generation === api.sessionGeneration()) setWriting(false);
    }
  }
  async function confirm() {
    if (!preview || !confirmed || writing) return;
    setWriting(true);
    setError("");
    const generation = api.sessionGeneration();
    try {
      const result = await accountsApi.confirmSessionsBatch({
        action: preview.action,
        user_ids: preview.user_ids,
        token: preview.token,
        confirm: true,
      });
      if (generation !== api.sessionGeneration()) return;
      setPreview(undefined);
      setSelected([]);
      setConfirmed(false);
      try {
        await onCompleted(
          `Cierre de sesiones completado: ${result.processed} usuarios, ${result.revoked_sessions} sesiones.`,
        );
      } catch {
        setError(
          "La operación se completó, pero no se pudo actualizar la vista o la campana. No repitas el cierre.",
        );
      }
    } catch (reason) {
      if (generation === api.sessionGeneration()) {
        setError(
          `${errorOf(reason)} Vuelve a consultar y preparar la vista previa; no se reintentará automáticamente.`,
        );
        setPreview(undefined);
        setConfirmed(false);
      }
    } finally {
      if (generation === api.sessionGeneration()) setWriting(false);
    }
  }
  if (!eligible.length) return null;
  return (
    <details className="account-review-tools">
      <summary>Comparar usuarios y revisar cierre de sesiones</summary>
      <p>
        Selecciona personas de la página cargada. El servidor comprueba que sean
        administrables y que conserves autoridad; elegirlas aquí no concede
        permiso. Máximo 20, sin incluir tu cuenta.
      </p>
      <fieldset disabled={busy || writing}>
        <legend>Personas para revisar</legend>
        {eligible.map((user) => (
          <label className="check" key={user.id}>
            <input
              type="checkbox"
              checked={selected.includes(user.id)}
              disabled={!selected.includes(user.id) && selected.length >= 20}
              onChange={(event) => {
                setSelected(
                  event.target.checked
                    ? [...selected, user.id]
                    : selected.filter((id) => id !== user.id),
                );
                setComparison(undefined);
                setPreview(undefined);
                setConfirmed(false);
              }}
            />
            {user.display_name}
          </label>
        ))}
      </fieldset>
      <p>{selected.length} personas seleccionadas en esta página</p>
      {choices.length > 0 && (
        <label>
          Área para comparar permisos
          <select
            value={scope}
            disabled={writing}
            onChange={(event) => {
              setScope(event.target.value);
              setComparison(undefined);
            }}
          >
            <option value="">Selecciona un área autorizada</option>
            {choices.map((id) => (
              <option key={id} value={id}>
                {scopeLabel(id, me)}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="account-review-actions">
        <button
          className="secondary configuration-action"
          disabled={
            busy || writing || selected.length !== 2 || !choices.includes(scope)
          }
          onClick={() => void review("compare")}
        >
          <UiIcon name="matrix" />
          Comparar los dos usuarios
        </button>
        <button
          className="secondary configuration-action"
          disabled={busy || writing || !canRevoke}
          onClick={() => void review("revoke")}
        >
          <UiIcon name="eye" />
          Preparar cierre de sesiones
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {writing && <p role="status">Comprobando la operación…</p>}
      {comparison && (
        <section>
          <h3>
            {comparison.before.display_name} (A) frente a{" "}
            {comparison.after.display_name} (B)
          </h3>
          <p>
            Revisiones: {comparison.before.revision} /{" "}
            {comparison.after.revision}. Solo consulta; no se copian permisos.
          </p>
          {(
            [
              ["common", "Comunes"],
              ["added", "Solo en B"],
              ["removed", "Solo en A"],
            ] as const
          ).map(([key, label]) => (
            <section key={key}>
              <h4>
                {label} · {comparison.counts[key]}
              </h4>
              <ul>
                {comparison[key].map((permission, index) => (
                  <li key={index}>
                    {labels[permission.capability]} ·{" "}
                    {permission.effective_scope === "team"
                      ? "Grupo asignado"
                      : permission.effective_scope === "resource"
                        ? "Maestra autorizada"
                        : "Área"}
                    {permission.resource_id
                      ? ` · Ref. ${permission.resource_id}`
                      : ""}
                    {permission.delegable ? " · Delegable" : ""}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </section>
      )}
      {preview && (
        <Modal
          icon="shield"
          busy={writing}
          title="Revisar cierre de sesiones de usuarios"
          onClose={() => {
            if (!writing) setPreview(undefined);
          }}
          footer={
            <div className="account-review-actions">
              <button
                className="secondary configuration-action"
                disabled={writing}
                onClick={() => setPreview(undefined)}
              >
                <UiIcon name="close" />
                Cancelar
              </button>
              <button
                className="danger configuration-action"
                disabled={
                  !confirmed ||
                  writing ||
                  Date.parse(preview.expires_at) <= Date.now()
                }
                onClick={() => void confirm()}
              >
                <UiIcon name="logout" />
                Confirmar cierre de sesiones de usuarios
              </button>
            </div>
          }
        >
          <p>
            El servidor prevé cerrar {preview.sessions_to_revoke} sesiones de{" "}
            {preview.requested} personas. Tu sesión administrativa se conserva.
            No cambia cuentas, roles ni equipos.
          </p>
          <p>
            Vista previa válida hasta {personalDate(preview.expires_at)} ·
            America/Lima
          </p>
          <ul>
            {preview.targets.map((target) => (
              <li key={target.user_id}>
                {target.display_name} · {target.active_sessions} sesiones
              </li>
            ))}
          </ul>
          <label className="check">
            <input
              type="checkbox"
              checked={confirmed}
              disabled={writing}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            Confirmo el cierre de sesiones de estas personas
          </label>
        </Modal>
      )}
    </details>
  );
}
