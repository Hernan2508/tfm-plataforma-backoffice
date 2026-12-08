import { useEffect, useRef, useState } from "react";
import { Modal } from "../../shared/ui/Modal";
import { UiIcon } from "../../shared/ui/UiIcon";
import { Notice } from "../../shared/ui/feedback";
import type { TransferProgress } from "../../shared/api/transfer";
import { failureMessage, upload, type Load, type UploadResult } from "./client";

export function PretemporalUpload({
  onClose,
  onLoaded,
}: {
  onClose: () => void;
  onLoaded: (load: Load, reused: boolean) => void;
}) {
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<UploadResult>();
  const [progress, setProgress] = useState<TransferProgress>();
  const controller = useRef<AbortController | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => () => controller.current?.abort(), []);
  async function submit() {
    if (!file || busy) return;
    if (
      !file.name.toLowerCase().endsWith(".zip") ||
      file.size > 16 * 1024 * 1024 ||
      !file.size
    ) {
      setError("Selecciona un archivo .zip de hasta 16 MiB.");
      return;
    }
    setBusy(true);
    setError("");
    setResult(undefined);
    const abort = new AbortController();
    controller.current = abort;
    try {
      const response = await upload(file, abort.signal, setProgress);
      if (response.batch) onLoaded(response.batch, response.reused);
      else setResult(response);
    } catch (failure) {
      if (!abort.signal.aborted) setError(failureMessage(failure));
    } finally {
      if (!abort.signal.aborted) setBusy(false);
    }
  }
  return (
    <Modal
      title="Cargar Pretemporal"
      icon="upload"
      className="pretemporal-modal"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button className="secondary" disabled={busy} onClick={onClose}>
            <UiIcon name="close" />
            Cancelar
          </button>
          <button disabled={!file || busy} onClick={() => void submit()}>
            <UiIcon name="upload" />
            {busy ? "Procesando…" : "Subir archivo"}
          </button>
        </>
      }
    >
      <p className="pretemporal-intro">
        Sube el ZIP exportado de PSI. Separaremos los registros recepcionados y
        pendientes en una sola carga.
      </p>
      <div className="pretemporal-instructions">
        <section>
          <UiIcon name="file" />
          <h3>Conserva el formato</h3>
          <p>
            CSV en UTF-8, separados por comas y con las mismas cabeceras. No
            necesitas descomprimir el ZIP.
          </p>
        </section>
        <section>
          <UiIcon name="check" />
          <h3>Ticket es obligatorio</h3>
          <p>
            Omitimos los registros con requerimiento vacío o solo espacios. Los
            demás campos pueden quedar vacíos; un Ticket repetido se conserva.
          </p>
        </section>
      </div>
      <div className="pretemporal-file">
        <span>Archivo ZIP</span>
        <input
          ref={picker}
          hidden
          aria-label="Archivo ZIP"
          type="file"
          accept=".zip,application/zip"
          disabled={busy}
          onChange={(event) => {
            setFile(event.target.files?.[0]);
            setError("");
            setResult(undefined);
          }}
        />
        <div className="pretemporal-picker">
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => picker.current?.click()}
          >
            <UiIcon name="file" />
            Seleccionar ZIP
          </button>
          <span>{file?.name || "Ningún archivo seleccionado"}</span>
        </div>
        <small>
          Hasta 16 MiB · 100 CSV · 100.000 registros. Cabeceras Ticket, estado y
          requerimiento para identificar, clasificar y filtrar.
        </small>
      </div>
      {busy && (
        <div className="pretemporal-progress" role="status" aria-live="polite">
          <UiIcon name="flow" />
          <span>
            {progress?.phase === "upload"
              ? "Enviando archivo…"
              : "Validando y guardando los registros…"}
          </span>
          <progress
            aria-label="Carga del ZIP"
            value={
              progress?.phase === "upload" && progress.total
                ? progress.loaded
                : undefined
            }
            max={
              progress?.phase === "upload" && progress.total
                ? progress.total
                : undefined
            }
          />
        </div>
      )}
      <Notice error message={error} />
      {result && (
        <section className="pretemporal-diagnostics" role="alert">
          <h3>
            <UiIcon name="close" />
            No se guardó ninguna carga
          </h3>
          <p>
            {result.records.toLocaleString("es-PE")} registros leídos. Corrige
            los errores y selecciona el ZIP actualizado.
          </p>
          {result.errors.map((issue) => (
            <details key={issue.code} open>
              <summary>
                {issue.message}
                <strong>{issue.count.toLocaleString("es-PE")} registros</strong>
              </summary>
              <ul>
                {issue.examples.map((example, i) => (
                  <li key={i}>
                    {example.file} · fila {example.row}
                  </li>
                ))}
              </ul>
              <small>Hasta 10 ejemplos por tipo de error.</small>
            </details>
          ))}
        </section>
      )}
      <p className="pretemporal-note">
        <UiIcon name="lock" />
        La carga es privada para tu cuenta. Si hay errores, no se guarda
        parcialmente.
      </p>
    </Modal>
  );
}
