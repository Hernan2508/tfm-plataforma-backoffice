import { useState } from "react";
import type { Body } from "../../shared/api/accessClient";
import { Form } from "../../shared/ui/forms";
import { Modal } from "../../shared/ui/Modal";
import { UiIcon } from "../../shared/ui/UiIcon";
import { IdentityAvatar } from "../../shared/ui/IdentityAvatar";
import { membershipRoleLabel } from "../../shared/ui/UserAreas";
import type { Responsibilities, ResponsibilityAssignment } from "./model";
import {
  MasterResponsibilityPicker,
  type ResponsibilityCandidate,
} from "./MasterResponsibilityPicker";
export type ResponsibilityIntent = {
  kind: "add" | "replace" | "remove";
  assignment?: ResponsibilityAssignment;
};
export function MasterResponsibilityEditor({
  masterId,
  masterName,
  context,
  value,
  intent,
  disabled,
  busy,
  needsReload,
  onReload,
  onSave,
  onCancel,
}: {
  masterId: string;
  masterName: string;
  context: string;
  value: Responsibilities;
  intent: ResponsibilityIntent;
  disabled: boolean;
  busy: boolean;
  needsReload: boolean;
  onReload: () => void;
  onSave: (body: Body<"updateMasterResponsibilities">) => Promise<void>;
  onCancel: () => void;
}) {
  const selectionContext = JSON.stringify([context, masterId]);
  const [selection, setSelection] = useState<{
    context: string;
    person: ResponsibilityCandidate;
  }>();
  const selected =
    selection?.context === selectionContext ? selection.person : undefined;
  const needsPerson = intent.kind !== "remove";
  const actions = (
    <div className="master-responsibility-operation-actions">
      <button
        type="button"
        className="master-operation-cancel"
        disabled={busy}
        onClick={onCancel}
      >
        <UiIcon name="close" />
        Cancelar operación
      </button>
      <Form
        className="master-responsibility-change"
        text={
          intent.kind === "remove"
            ? "Confirmar retirada de designación"
            : intent.kind === "replace"
              ? "Confirmar cambio de persona"
              : "Confirmar nuevo responsable"
        }
        submitIcon={intent.kind === "remove" ? "trash" : "users"}
        disabled={disabled || (needsPerson && !selected)}
        success={false}
        reset={false}
        submit={async () => {
          if (disabled) return;
          if (needsPerson && !selected)
            throw new Error("Selecciona una persona del listado autorizado.");
          await onSave({
            expected_revision: value.revision,
            add_user_ids: needsPerson && selected ? [selected.id] : [],
            remove_assignment_ids: intent.assignment
              ? [intent.assignment.id]
              : [],
          });
        }}
      >
        {null}
      </Form>
    </div>
  );
  return (
    <Modal
      title={
        intent.kind === "add"
          ? "Agregar responsable"
          : intent.kind === "replace"
            ? "Cambiar persona designada"
            : "Retirar designación"
      }
      icon={needsPerson ? "users" : "trash"}
      closeLabel="Cerrar operación de responsables"
      className={`master-responsibility-operation master-work-modal${needsPerson ? "" : " is-removal"}`}
      busy={busy}
      onClose={onCancel}
      footer={actions}
    >
      {intent.assignment && (
        <div className="master-designation-selected">
          <IdentityAvatar name={intent.assignment.responsible.display_name} />
          <div>
            <span>Designación actual</span>
            <strong>{intent.assignment.responsible.display_name}</strong>
            <small>{membershipRoleLabel(intent.assignment.role)}</small>
          </div>
        </div>
      )}
      {needsPerson && (
        <MasterResponsibilityPicker
          key={`${context}:${masterId}`}
          masterId={masterId}
          context={context}
          disabled={disabled}
          selected={selected}
          onChange={(person) =>
            setSelection(
              person ? { context: selectionContext, person } : undefined,
            )
          }
        />
      )}
      <p className="master-operation-effect">
        {intent.kind === "remove"
          ? "Se retirará únicamente esta designación. La cuenta, sus permisos y el historial se conservan."
          : intent.kind === "replace"
            ? "Se terminará la designación anterior y se agregará a la persona seleccionada en una sola operación, conservando el historial y los permisos."
            : "Se agregará a la persona seleccionada como responsable de esta maestra, sin modificar sus permisos."}
      </p>
      <section
        className="master-operation-summary"
        aria-label="Resumen de la operación"
      >
        <h3>Antes de confirmar</h3>
        <dl>
          <div>
            <dt>Maestra</dt>
            <dd>{masterName}</dd>
          </div>
          {intent.assignment && (
            <div>
              <dt>
                {intent.kind === "remove"
                  ? "Retirar designación de"
                  : "Cambiar designación de"}
              </dt>
              <dd>{intent.assignment.responsible.display_name}</dd>
            </div>
          )}
          {needsPerson && (
            <div>
              <dt>
                {intent.kind === "replace"
                  ? "Nueva persona responsable"
                  : "Agregar como responsable"}
              </dt>
              <dd>
                {selected
                  ? `${selected.display_name} · ${membershipRoleLabel(selected.role)}`
                  : "Selecciona una persona para continuar."}
              </dd>
            </div>
          )}
        </dl>
      </section>
      {needsReload && (
        <div className="master-operation-recovery">
          <p>Actualiza la lista antes de volver a intentar esta operación.</p>
          <button className="secondary" disabled={busy} onClick={onReload}>
            <UiIcon name="audit" />
            Actualizar responsables
          </button>
        </div>
      )}
    </Modal>
  );
}
