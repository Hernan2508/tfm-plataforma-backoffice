import { Form } from "../../shared/ui/forms";
import type { components } from "../../contract";
import type { ImportPreview } from "./model";
import { mastersApi } from "./api";
import { useRequestId } from "./useRequestId";
import { useState } from "react";
import { UiIcon } from "../../shared/ui/UiIcon";
import { MasterDiscardDialog } from "./MasterDiscardDialog";
type Confirm = components["schemas"]["MasterImportConfirmResult"];
export function MasterPreviewActions({
  masterId,
  draftId,
  preview,
  disabled,
  onValidate,
  onConfirm,
  discard,
}: {
  masterId: string;
  draftId: string;
  preview: ImportPreview;
  disabled: boolean;
  onValidate: (
    work: (signal?: AbortSignal) => Promise<ImportPreview>,
  ) => Promise<void>;
  onConfirm: (work: () => Promise<Confirm>) => Promise<void>;
  discard?: { name: string; period: string; run: () => Promise<void> };
}) {
  const requestId = useRequestId();
  const [showDiscard, setShowDiscard] = useState(false);
  return (
    <section className="card">
      <h2>Validación de previsualización</h2>
      <p>
        {preview.row_count} filas · {preview.error_count} errores ·{" "}
        {preview.warning_count} avisos.
      </p>
      <p>
        Los campos vacíos informativos no bloquean por sí solos. Los errores de
        clave o estructura deben corregirse.
      </p>
      <button
        className="secondary"
        disabled={disabled || preview.status !== "preview"}
        onClick={() =>
          void onValidate((signal) =>
            mastersApi.validateImport(
              masterId,
              draftId,
              preview.id,
              {
                expected_revision: preview.revision,
                expected_draft_revision: preview.draft_revision,
              },
              signal,
            ),
          ).catch(() => {})
        }
      >
        Revalidar previsualización
      </button>
      <Form
        className="master-preview-confirm-form"
        disabled={
          disabled || !preview.can_confirm || preview.status !== "preview"
        }
        text="Confirmar reemplazo del borrador"
        success={false}
        reset={false}
        submit={async () =>
          onConfirm(() =>
            mastersApi.confirmImport(masterId, draftId, preview.id, {
              expected_revision: preview.revision,
              expected_draft_revision: preview.draft_revision,
              request_id: requestId(
                `${preview.id}:${preview.revision}:${preview.draft_revision}`,
              ),
              confirm_replace: true,
            }),
          )
        }
      >
        <label className="check">
          <input type="checkbox" required />
          Confirmo reemplazar las filas del borrador con esta previsualización
          validada. No se publica ni se modifica el archivo original.
        </label>
      </Form>
      {discard && (
        <button
          type="button"
          className="master-discard-trigger"
          disabled={disabled}
          onClick={() => setShowDiscard(true)}
        >
          <UiIcon name="trash" /> Descartar importación
        </button>
      )}
      {discard && showDiscard && (
        <MasterDiscardDialog
          kind="importación"
          name={discard.name}
          period={discard.period}
          onClose={() => setShowDiscard(false)}
          onConfirm={discard.run}
        />
      )}
    </section>
  );
}
