import type { Draft, ImportPreview } from "./model";
import { UiIcon } from "../../shared/ui/UiIcon";
export function MasterWorkflow({
  draft,
  preview,
  published,
  dirty,
  hasRows = false,
}: {
  draft?: Draft;
  preview?: ImportPreview;
  published: boolean;
  dirty: boolean;
  hasRows?: boolean;
}) {
  const validated =
    !!draft &&
    draft.validated_revision === draft.revision &&
    draft.validation_summary.is_valid;
  const isPublished = published || draft?.status === "published";
  const step = isPublished
    ? 4
    : preview
      ? 1
      : validated && !dirty
        ? 3
        : hasRows || (draft && draft.validation_summary.row_count > 0)
          ? 2
          : 0;
  const labels = [
    "Preparar datos",
    "Revisar importación (si procede)",
    "Validar revisión",
    "Revisar y publicar",
    "Versión publicada",
  ];
  const next = dirty
    ? "Revisa y guarda los cambios pendientes; después valida la nueva revisión."
    : isPublished
      ? "Consulta de solo lectura. Las correcciones se preparan en otro borrador."
      : preview
        ? preview.can_confirm
          ? "Revisa y confirma la previsualización para incorporarla al borrador; todavía no publica."
          : "Corrige las incidencias y revalida la previsualización."
        : validated
          ? "Revisa el contenido y el periodo. Publica únicamente si tienes permiso y designación vigente como responsable."
          : step === 0
            ? "Agrega filas o prepara una importación para este borrador."
            : "Valida la revisión guardada y resuelve las incidencias antes de publicar.";
  return (
    <section
      className="master-workflow"
      aria-label="Estado del trabajo de la maestra"
    >
      <ol>
        {labels.map((label, index) => (
          <li key={label} aria-current={index === step ? "step" : undefined}>
            <UiIcon
              name={
                index === step ? (isPublished ? "check" : "arrow") : "clock"
              }
            />
            <span>{label}</span>
          </li>
        ))}
      </ol>
      <p role="status">{next}</p>
      {draft && (
        <small>
          Revisión {draft.revision}
          {validated
            ? ` · Validada: ${draft.validated_revision}`
            : " · Sin validación vigente"}
        </small>
      )}
    </section>
  );
}
