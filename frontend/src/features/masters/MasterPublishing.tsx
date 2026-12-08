import { useState } from "react";
import { Link } from "react-router";
import type { components } from "../../contract";
import { Form, Field } from "../../shared/ui/forms";
import type { Draft, Version } from "./model";
import { MasterDiagnostics } from "./MasterDiagnostics";
import { useRequestId } from "./useRequestId";
import { mastersApi } from "./api";
import { periodLabel, validDailyPeriod } from "./periods";
type Validation = components["schemas"]["MasterDraftValidation"];
export function MasterPublishing({
  masterId,
  draft,
  disabled,
  canValidate,
  canPublish,
  onValidate,
  onPublish,
}: {
  masterId: string;
  draft: Draft;
  disabled: boolean;
  canValidate: boolean;
  canPublish: boolean;
  onValidate: (work: () => Promise<Validation>) => Promise<Validation>;
  onPublish: (work: () => Promise<Version>) => Promise<void>;
}) {
  const [validation, setValidation] = useState<Validation>();
  const requestId = useRequestId();
  const daily = validDailyPeriod(draft.period);
  const displayPeriod = daily ? periodLabel(draft.period) : draft.period;
  const ready =
    draft.validated_revision === draft.revision &&
    draft.validation_summary.is_valid &&
    (validation?.draft.revision === draft.revision
      ? validation.can_publish
      : true);
  return (
    <section className="card">
      <h2>Validar y publicar</h2>
      <p>
        {daily ? "Fecha" : "Periodo"}: <strong>{displayPeriod}</strong> ·
        Revisión {draft.revision}. La publicación crea una versión inmutable y
        no requiere aprobación de otra persona.
      </p>
      <p>
        <Link
          to={`/masters/${encodeURIComponent(masterId)}#comparar-documentos`}
        >
          Revisar documentos disponibles para comparar
        </Link>
        . Si ya existe otra versión, compara el borrador validado antes de
        publicar. Se necesitan dos documentos elegibles y una clave compatible.
      </p>
      {canValidate && (
        <button
          className="secondary"
          disabled={disabled}
          onClick={() =>
            void onValidate(() =>
              mastersApi.validate(masterId, draft.id, {
                expected_revision: draft.revision,
              }),
            )
              .then(setValidation)
              .catch(() => {})
          }
        >
          Validar borrador
        </button>
      )}
      {validation?.draft.revision === draft.revision && (
        <MasterDiagnostics items={validation.diagnostics} />
      )}
      {!ready && (
        <p className="muted">
          {canValidate
            ? "Valida esta revisión y resuelve los errores antes de publicar."
            : "Esta revisión necesita que un editor la valide antes de publicar."}
        </p>
      )}
      {canPublish ? (
        <Form
          disabled={disabled || !ready}
          text="Publicar versión"
          success={false}
          reset={false}
          submit={async (values) => {
            await onPublish(() =>
              mastersApi.publish(masterId, draft.id, {
                expected_revision: draft.revision,
                request_id: requestId(
                  `${draft.id}:${draft.revision}:${values.reason}`,
                ),
                period: draft.period,
                reason: values.reason.trim(),
              }),
            );
          }}
        >
          <Field name="reason" label="Motivo de publicación" maxLength={1000} />
          <label className="check">
            <input type="checkbox" required />
            He revisado {daily ? "la fecha" : "el periodo"} {displayPeriod}, el
            contenido y la estructura de esta revisión.
          </label>
        </Form>
      ) : (
        <p className="muted">
          Puedes validar; la publicación corresponde al responsable con permiso
          específico.
        </p>
      )}
    </section>
  );
}
