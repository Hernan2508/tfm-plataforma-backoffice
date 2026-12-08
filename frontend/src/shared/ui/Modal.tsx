import { useId, useRef, type ReactNode } from "react";
import { UiIcon, type IconName } from "./UiIcon";
import "./Modal.css";
import { useDialogFocus, trapDialogTab } from "./dialogFocus";
export function Modal({
  title,
  children,
  onClose,
  busy = false,
  icon,
  closeLabel = "Cerrar",
  footer,
  className = "",
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  busy?: boolean;
  icon: IconName;
  closeLabel?: string;
  footer?: ReactNode;
  className?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useDialogFocus(dialog);
  return (
    <dialog
      ref={dialog}
      className={`modal ${className}`.trim()}
      aria-labelledby={titleId}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        event.stopPropagation();
        if (!busy) onClose();
      }}
      onClick={(event) => {
        event.stopPropagation();
        if (!busy && event.target === event.currentTarget) onClose();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          if (!busy) onClose();
          return;
        }
        trapDialogTab(event);
      }}
    >
      <div className="modal-surface">
        <header className="modal-header">
          <h2 id={titleId}>
            <UiIcon name={icon} />
            {title}
          </h2>
          <button
            type="button"
            className="secondary modal-close-button"
            aria-label={closeLabel}
            disabled={busy}
            onClick={onClose}
          >
            <UiIcon name="close" />
          </button>
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-footer">{footer}</footer>}
      </div>
    </dialog>
  );
}
