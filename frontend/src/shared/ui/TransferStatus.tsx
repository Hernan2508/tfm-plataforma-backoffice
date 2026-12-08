import type { TransferProgress } from "../api/transfer";
import "./TransferStatus.css";
const labels = {
  upload: "Enviando archivo",
  download: "Recibiendo archivo",
  processing: "Procesando en el servidor",
  preparing: "Preparando archivo en el servidor",
};
export function TransferStatus({ progress }: { progress?: TransferProgress }) {
  if (!progress) return null;
  const total = progress.total && progress.total > 0 ? progress.total : null;
  const bytes = new Intl.NumberFormat("es-PE").format(progress.loaded);
  return (
    <div className="transfer-status" data-phase={progress.phase}>
      <p key={progress.phase} role="status">
        {labels[progress.phase]}
      </p>
      <progress
        aria-label={labels[progress.phase]}
        max={total ?? undefined}
        value={total ? progress.loaded : undefined}
      />
      <span>
        {progress.phase === "upload" || progress.phase === "download"
          ? `${bytes} bytes${total ? ` de ${new Intl.NumberFormat("es-PE").format(total)} · ${Math.min(100, Math.floor((progress.loaded / total) * 100))}%` : " · total no disponible"}`
          : "Duración no disponible. La transferencia no acredita el procesamiento completo."}
      </span>
    </div>
  );
}
