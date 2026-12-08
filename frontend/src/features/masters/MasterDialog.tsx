import { useId, useRef, type ReactNode, type RefObject } from "react";
import { useDialogFocus, trapDialogTab } from "../../shared/ui/dialogFocus";
export function MasterDialog({
  title,
  children,
  onClose,
  className,
  restoreFocus,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  className?: string;
  restoreFocus?: RefObject<HTMLElement | null>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useDialogFocus(dialog, restoreFocus);
  return (
    <dialog
      className={`master-dialog${className ? ` ${className}` : ""}`}
      ref={dialog}
      aria-labelledby={titleId}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        } else trapDialogTab(event);
      }}
    >
      <h2 id={titleId}>{title}</h2>
      {children}
    </dialog>
  );
}
