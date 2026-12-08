import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import type { ImportPreview } from "./model";
import { UiIcon } from "../../shared/ui/UiIcon";
export function MasterImportGuide({
  masterId,
  draftId,
  preview,
  disabled,
  children,
  diagnostics,
}: {
  masterId: string;
  draftId: string;
  preview: ImportPreview;
  disabled: boolean;
  children: ReactNode;
  diagnostics: ReactNode;
}) {
  const [step, setStep] = useState<"file" | "issues" | "confirm">("issues");
  const current = step === "confirm" && !preview.can_confirm ? "issues" : step;
  return (
    <section className="master-import-guide card">
      <h2>Importación guiada</h2>
      <nav aria-label="Pasos de importación">
        <ol>
          <li>
            <button
              className="secondary"
              aria-current={current === "file" ? "step" : undefined}
              onClick={() => setStep("file")}
            >
              <UiIcon name="file" />
              1. Archivo · recibido
            </button>
          </li>
          <li>
            <button
              className="secondary"
              aria-current={current === "issues" ? "step" : undefined}
              onClick={() => setStep("issues")}
            >
              <UiIcon name="audit" />
              2. Incidencias · {preview.error_count} errores
            </button>
          </li>
          <li>
            <button
              className="secondary"
              disabled={disabled || !preview.can_confirm}
              aria-current={current === "confirm" ? "step" : undefined}
              onClick={() => setStep("confirm")}
            >
              <UiIcon name="check" />
              3. Confirmar
            </button>
          </li>
        </ol>
      </nav>
      <p>
        Previsualización actual conservada en esta sesión. Elegir un paso no
        confirma ni publica datos.
      </p>
      <div hidden={current !== "file"}>
        <h3>Archivo recibido</h3>
        <p>
          Esta previsualización contiene {preview.row_count} filas; revisión{" "}
          {preview.revision}, vinculada a la revisión {preview.draft_revision}{" "}
          del borrador. Al volver a los otros pasos se conserva la misma hoja.
        </p>
        <button className="secondary" onClick={() => setStep("issues")}>
          <UiIcon name="arrow" />
          Ir a incidencias
        </button>
        <p>
          <Link
            aria-disabled={disabled || undefined}
            onClick={(event) => {
              if (disabled) event.preventDefault();
            }}
            to={`/masters/${masterId}/drafts/${draftId}#importar`}
          >
            Elegir otro archivo
          </Link>{" "}
          inicia otra importación; no es un paso de esta previsualización.
        </p>
      </div>
      <div hidden={current !== "issues"}>
        {diagnostics}
        <p>
          {preview.row_count} filas · {preview.error_count} errores ·{" "}
          {preview.warning_count} avisos. Corrige en la hoja y revalida antes de
          confirmar.
        </p>
        <button
          className="secondary"
          disabled={disabled || !preview.can_confirm}
          onClick={() => setStep("confirm")}
        >
          <UiIcon name="arrow" />
          Continuar a confirmar
        </button>
      </div>
      <div className="master-import-stage" data-stage={current}>
        {children}
      </div>
    </section>
  );
}
