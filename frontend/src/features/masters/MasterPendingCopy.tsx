import { useRef, useState } from "react";
import { UiIcon } from "../../shared/ui/UiIcon";

export function MasterPendingCopy({ text }: { text: string }) {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    text: string;
    error: boolean;
  }>();
  const current = feedback?.text === text ? feedback : undefined;
  async function copy() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setFeedback(undefined);
    try {
      if (!navigator.clipboard?.writeText) throw new Error("unavailable");
      await navigator.clipboard.writeText(text);
      setFeedback({ text, error: false });
    } catch {
      setFeedback({ text, error: true });
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <textarea
        aria-label="Cambios pendientes para copiar"
        readOnly
        value={text}
        onFocus={(event) => event.currentTarget.select()}
      />
      <p
        className="master-copy-feedback"
        role="status"
        data-tone={current?.error ? "error" : "success"}
      >
        {current
          ? current.error
            ? "No se pudo copiar automáticamente. Selecciona el texto y usa Copiar en tu dispositivo."
            : "Cambios copiados. La copia no guarda ni publica datos."
          : busy
            ? "Copiando…"
            : "La copia conserva tus cambios pendientes en la hoja."}
      </p>
      <button
        type="button"
        className="secondary master-copy-action"
        aria-busy={busy}
        disabled={busy}
        onClick={() => void copy()}
      >
        <UiIcon
          key={current && !current.error ? "copied" : "copy"}
          name={current && !current.error ? "check" : "file"}
        />
        Copiar cambios
      </button>
    </>
  );
}
