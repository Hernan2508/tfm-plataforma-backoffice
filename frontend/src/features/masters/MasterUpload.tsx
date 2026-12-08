import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { Form } from "../../shared/ui/forms";
import { mastersApi } from "./api";
import type { ImportPreview } from "./model";
import { validateMasterFile, fileImportBody } from "./draftImport";
import { Modal } from "../../shared/ui/Modal";
import { UiIcon } from "../../shared/ui/UiIcon";
import { TransferStatus } from "../../shared/ui/TransferStatus";
import type { TransferProgress } from "../../shared/api/transfer";
export { validateMasterFile } from "./draftImport";
export function MasterUpload({
  masterId,
  draftId,
  revision,
  disabled,
  onCreate,
}: {
  masterId: string;
  draftId: string;
  revision: number;
  disabled: boolean;
  onCreate: (
    work: (signal?: AbortSignal) => Promise<ImportPreview>,
  ) => Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<TransferProgress>();
  const [error, setError] = useState("");
  const { hash } = useLocation();
  const [open, setOpen] = useState(hash === "#importar");
  useEffect(() => {
    if (hash === "#importar") setOpen(true);
  }, [hash]);
  return (
    <>
      <button
        className="master-action"
        data-icon="upload"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <UiIcon name="upload" />
        Subir Excel o CSV
      </button>
      {open && (
        <Modal
          title="Subir Excel o CSV"
          icon="upload"
          closeLabel="Cerrar carga de archivo"
          busy={disabled}
          onClose={() => setOpen(false)}
        >
          <p>
            Primero se crea una previsualización editable. Solo al confirmar
            expresamente se reemplazan los datos del borrador. No se publica.
          </p>
          <Form
            disabled={disabled}
            text="Previsualizar archivo"
            success={false}
            reset={false}
            submit={async () => {
              if (disabled) return;
              const file = input.current?.files?.[0];
              const error = file
                ? validateMasterFile(file)
                : "Selecciona un archivo.";
              setError(error);
              if (error || !file) return;
              const data = fileImportBody(revision, file);
              try {
                await onCreate((signal) =>
                  mastersApi.createImport(
                    masterId,
                    draftId,
                    data,
                    setProgress,
                    signal,
                  ),
                );
              } finally {
                setProgress(undefined);
              }
            }}
          >
            <label className="field">
              Archivo CSV o XLSX
              <input
                type="file"
                ref={input}
                accept=".csv,.xlsx"
                required
                disabled={disabled}
              />
            </label>
            <p className="muted">
              Hasta 30.000 filas y 100 columnas. No se ejecutan fórmulas, macros
              ni referencias externas. El servidor comprueba también estructura
              y expansión.
            </p>
            <div className="master-inline-feedback" role="alert">
              {error}
            </div>
            <TransferStatus progress={progress} />
          </Form>
        </Modal>
      )}
    </>
  );
}
