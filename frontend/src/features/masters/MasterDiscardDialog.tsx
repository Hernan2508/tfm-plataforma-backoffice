import { useEffect, useId, useRef, useState } from "react";
import { ApiError, errorOf } from "../../shared/api/accessClient";
import { Modal } from "../../shared/ui/Modal";
import { UiIcon } from "../../shared/ui/UiIcon";
import { periodLabel } from "./periods";
import "./MasterDiscardDialog.css";

const copy = {
  borrador: {
    title: "Descartar borrador",
    pending: "Descartando…",
    description:
      "El borrador y sus cargas pendientes saldrán del listado. Se conservan las fuentes originales y las versiones publicadas.",
  },
  importación: {
    title: "Descartar importación",
    pending: "Descartando…",
    description:
      "La carga pendiente saldrá de la lista. Se conservan el borrador y el archivo original.",
  },
  fuente: {
    title: "Eliminar archivo",
    pending: "Eliminando…",
    description:
      "El archivo saldrá del listado activo. Se conservan el original, las cargas ya aplicadas y los reportes anteriores.",
  },
  versión: {
    title: "Eliminar versión",
    pending: "Eliminando…",
    description:
      "La versión saldrá del listado activo. Se conservan su historial, las cargas ya aplicadas y los reportes anteriores.",
  },
};

export function MasterDiscardDialog({
  kind,
  name,
  period,
  onClose,
  onConfirm,
}: {
  kind: keyof typeof copy;
  name: string;
  period: string;
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const inputId = useId();
  const submitting = useRef(false);
  const feedback = useRef<HTMLParagraphElement>(null);
  const [confirmation, setConfirmation] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const formId = `${inputId}-form`;
  const archives = kind === "fuente" || kind === "versión";
  const phrase = archives ? "ELIMINAR" : "DESCARTAR";
  const canConfirm =
    confirmation === phrase && (!archives || reason.trim().length >= 10);
  const { title, pending, description } = copy[kind];
  useEffect(() => {
    if (error) feedback.current?.focus();
  }, [error]);
  return (
    <Modal
      title={title}
      icon="trash"
      busy={busy}
      onClose={onClose}
      className="master-discard-dialog"
      footer={
        <div className="master-discard-actions">
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={onClose}
          >
            Cancelar
          </button>
          <button
            type="submit"
            form={formId}
            className="master-discard-submit"
            disabled={busy || stale || !canConfirm}
          >
            <UiIcon name="trash" />
            {busy ? pending : title}
          </button>
        </div>
      }
    >
      <div className="master-discard-target">
        <UiIcon name="file" />
        <div>
          <strong>{name}</strong>
          <span>{periodLabel(period)}</span>
        </div>
      </div>
      <p>{description}</p>
      <form
        id={formId}
        aria-busy={busy}
        onSubmit={async (event) => {
          event.preventDefault();
          if (!canConfirm || submitting.current || stale) return;
          submitting.current = true;
          setBusy(true);
          setError("");
          try {
            await onConfirm(reason.trim());
          } catch (error) {
            if (
              error instanceof ApiError &&
              (error.status === 409 || error.status === 404)
            ) {
              setStale(true);
              setError(
                "El registro cambió o ya no está disponible. Cierra este cuadro y actualiza la página.",
              );
            } else setError(errorOf(error));
          } finally {
            submitting.current = false;
            setBusy(false);
          }
        }}
      >
        {archives && (
          <>
            <label htmlFor={`${inputId}-reason`}>Motivo de eliminación</label>
            <textarea
              id={`${inputId}-reason`}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              aria-describedby={`${inputId}-reason-help`}
              required
              minLength={10}
              maxLength={500}
              rows={2}
              disabled={busy || stale}
            />
            <p id={`${inputId}-reason-help`} className="master-discard-hint">
              Entre 10 y 500 caracteres. El motivo se registra en la actividad.
            </p>
          </>
        )}
        <label htmlFor={inputId}>
          Escribe <strong>{phrase}</strong> para confirmar
        </label>
        <input
          id={inputId}
          value={confirmation}
          onChange={(event) => setConfirmation(event.target.value)}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={phrase.length}
          disabled={busy || stale}
        />
        {error && (
          <p className="notice error" role="alert" tabIndex={-1} ref={feedback}>
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}
