import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { UiIcon } from "../../shared/ui/UiIcon";
import { SemanticBadge } from "../../shared/ui/SemanticBadge";
import type { ActionLegendItem } from "../../shared/ui/TableActions";
import "./MasterLegend.css";
export function MasterLegendHelp({
  kind,
  actions = [],
}: {
  kind: "acciones" | "estados";
  actions?: (ActionLegendItem & { description: string })[];
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const ignoreFocus = useRef(false);
  const id = useId();
  function close() {
    setOpen(false);
    if (trigger.current && document.activeElement !== trigger.current) {
      ignoreFocus.current = true;
      trigger.current.focus({ preventScroll: true });
    }
  }
  useEffect(() => {
    const node = popup.current;
    const button = trigger.current;
    if (!open || !node || !button) return;
    function position() {
      if (!node || !button) return;
      const box = button.getBoundingClientRect();
      const width = Math.min(360, window.innerWidth - 32);
      node.style.width = `${width}px`;
      const height = node.getBoundingClientRect().height;
      node.style.left = `${Math.max(16, Math.min(box.left, window.innerWidth - width - 16))}px`;
      node.style.top = `${Math.max(16, Math.min(box.bottom + 8, window.innerHeight - height - 16))}px`;
      node.style.visibility = "visible";
    }
    function outside(event: Event) {
      if (
        event.target instanceof Node &&
        !node?.contains(event.target) &&
        !button?.contains(event.target)
      )
        setOpen(false);
    }
    position();
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    document.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
    };
  }, [open]);
  return (
    <>
      <button
        ref={trigger}
        className="master-legend-help-button"
        type="button"
        aria-label={`Ayuda de ${kind}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onFocus={() => {
          if (ignoreFocus.current) {
            ignoreFocus.current = false;
            return;
          }
          setOpen(true);
        }}
        onClick={() => setOpen(true)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && open) {
            event.preventDefault();
            event.stopPropagation();
            close();
          }
        }}
      >
        <UiIcon name="help" />
      </button>
      {open &&
        trigger.current &&
        createPortal(
          <div
            ref={popup}
            id={id}
            role="dialog"
            aria-label={`Ayuda de ${kind}`}
            className="master-legend-help-popup"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                close();
              }
            }}
          >
            <div>
              <strong>
                {kind === "acciones"
                  ? "Acciones autorizadas"
                  : "Estados del documento"}
              </strong>
              <button
                className="secondary"
                aria-label="Cerrar ayuda"
                onClick={close}
              >
                <UiIcon name="close" />
              </button>
            </div>
            {kind === "acciones" ? (
              actions.length ? (
                <dl className="master-legend-items">
                  {actions.map(({ icon, label, tone, description }) => (
                    <div key={label}>
                      <dt>
                        <span
                          className={`table-action-sample action-tone-${tone}`}
                          data-icon={icon}
                        >
                          <UiIcon name={icon} />
                        </span>
                        {label}
                      </dt>
                      <dd>{description}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p>
                  Las acciones aparecen según tu acceso y el estado del archivo.
                </p>
              )
            ) : (
              <dl className="master-legend-items">
                <div>
                  <dt>
                    <SemanticBadge
                      label="Fuente registrada"
                      tone="info"
                      icon="file"
                    />
                  </dt>
                  <dd>Archivo original conservado.</dd>
                </div>
                <div>
                  <dt>
                    <SemanticBadge
                      label="Borrador"
                      tone="warning"
                      icon="edit"
                    />
                  </dt>
                  <dd>Versión editable en preparación.</dd>
                </div>
                <div>
                  <dt>
                    <SemanticBadge
                      label="Validado"
                      tone="success"
                      icon="check"
                    />
                  </dt>
                  <dd>La revisión actual superó las validaciones.</dd>
                </div>
                <div>
                  <dt>
                    <SemanticBadge
                      label="Publicado"
                      tone="success"
                      icon="check"
                    />
                  </dt>
                  <dd>Versión publicada para consulta de solo lectura.</dd>
                </div>
              </dl>
            )}
          </div>,
          trigger.current.closest("dialog") ?? document.body,
        )}
    </>
  );
}
