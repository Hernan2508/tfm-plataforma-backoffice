import { useCallback, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { UiIcon } from "./UiIcon";
import { Modal } from "./Modal";
import "./AccessHelp.css";
function AccessHelpContent() {
  const roles = [
    { title: "Visor", icon: "eye", detail: "Consulta información autorizada." },
    {
      title: "Operador",
      icon: "edit",
      detail: "Prepara y actualiza maestras autorizadas.",
    },
    {
      title: "Supervisor",
      icon: "users",
      detail:
        "En Configuración, consulta y gestiona únicamente a sus integrantes asignados, con los permisos correspondientes. En maestras actúa según sus permisos y responsabilidad.",
    },
    {
      title: "Admin",
      icon: "settings",
      detail: "Administra usuarios y accesos según sus permisos.",
    },
  ] as const;
  return (
    <div className="access-help-content">
      <p className="access-help-intro">
        El rol limita las opciones de Configuración. Los permisos autorizan las
        acciones dentro del área o del grupo asignado.
      </p>
      <dl className="access-help-roles">
        {roles.map((role) => (
          <div key={role.title}>
            <dt>
              <UiIcon name={role.icon} />
              {role.title}
            </dt>
            <dd>{role.detail}</dd>
          </div>
        ))}
      </dl>
      <section className="access-help-concept">
        <h3>
          <UiIcon name="shield" />
          Permisos y delegación
        </h3>
        <p>
          Delegar una acción permite conceder ese permiso dentro del alcance
          autorizado.
        </p>
      </section>
      <section className="access-help-concept">
        <h3>
          <UiIcon name="catalog" />
          Responsabilidad de maestra
        </h3>
        <p>
          Cambiar responsable es una operación distinta. Las responsabilidades
          no otorgan permisos por sí mismas.
        </p>
      </section>
    </div>
  );
}
export function AccessHelp({ inline = false }: { inline?: boolean }) {
  const [open, setOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [position, setPosition] = useState({
    top: 16,
    left: 16,
    width: 260,
    maxHeight: 120,
  });
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const place = useCallback((compact = false) => {
    const bounds = trigger.current?.getBoundingClientRect();
    if (!bounds) return;
    const width = Math.min(compact ? 260 : 380, window.innerWidth - 32);
    const maxHeight = Math.min(compact ? 120 : 420, window.innerHeight - 32);
    const below = window.innerHeight - bounds.bottom >= maxHeight + 24;
    const top = Math.max(
      16,
      Math.min(
        below ? bounds.bottom + 8 : bounds.top - maxHeight - 8,
        window.innerHeight - maxHeight - 16,
      ),
    );
    setPosition({
      width,
      maxHeight,
      top,
      left: Math.max(
        16,
        Math.min(bounds.right - width, window.innerWidth - width - 16),
      ),
    });
  }, []);
  const close = useCallback(() => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }, []);
  const tooltip = (
    <span
      id={`${id}-tip`}
      className={`access-help-tooltip${inline ? "" : " is-floating"}`}
      style={
        inline
          ? undefined
          : {
              ...position,
              display: !open && (hovered || focused) ? "block" : "none",
            }
      }
      role="tooltip"
    >
      Rol, permisos efectivos y responsabilidad son conceptos distintos.
    </span>
  );
  return (
    <div className={`access-help${open ? " is-open" : ""}`}>
      <button
        ref={trigger}
        type="button"
        className="access-help-trigger"
        aria-label="Ayuda sobre roles y permisos"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-describedby={`${id}-tip`}
        onPointerEnter={() => {
          setHovered(true);
          if (!inline && !open) place(true);
        }}
        onPointerLeave={() => setHovered(false)}
        onFocus={() => {
          setFocused(true);
          if (!inline && !open) place(true);
        }}
        onBlur={() => setFocused(false)}
        onClick={() => {
          if (!inline && !open) place(false);
          setOpen((value) => !value);
        }}
      >
        <UiIcon name="help" />
      </button>
      {inline ? tooltip : createPortal(tooltip, document.body)}
      {open &&
        createPortal(
          <Modal
            className="access-help-modal"
            icon="help"
            title="Roles, permisos y responsabilidades"
            closeLabel="Cerrar ayuda"
            onClose={close}
            footer={
              <button className="secondary" onClick={close}>
                <UiIcon name="check" />
                Entendido
              </button>
            }
          >
            <AccessHelpContent />
          </Modal>,
          document.body,
        )}
    </div>
  );
}
