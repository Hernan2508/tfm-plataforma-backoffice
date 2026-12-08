import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { Modal } from "../../shared/ui/Modal";
import { UiIcon } from "../../shared/ui/UiIcon";
import { Tooltip } from "../../shared/ui/Tooltip";
import { useWorkspaceNavigation } from "./WorkspaceNavigation";
const normalize = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase();
export function QuickNavigation() {
  const model = useWorkspaceNavigation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const opened = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const sheet = useRef<HTMLElement | null>(null);
  const host = useRef<HTMLElement | null>(null);
  const restoreFocus = useRef(false);
  function show() {
    if (opened.current) {
      input.current?.focus();
      return;
    }
    opened.current = true;
    origin.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    sheet.current =
      origin.current?.closest<HTMLElement>(".master-sheet") ?? null;
    host.current = sheet.current?.classList.contains("is-expanded")
      ? sheet.current
      : null;
    setQuery("");
    setOpen(true);
  }
  function close(restore = true) {
    opened.current = false;
    restoreFocus.current = restore;
    setOpen(false);
  }
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === "k" &&
        !event.altKey &&
        !event.shiftKey &&
        !event.isComposing
      ) {
        event.preventDefault();
        event.stopPropagation();
        show();
      }
    };
    document.addEventListener("keydown", keyboard);
    return () => document.removeEventListener("keydown", keyboard);
  }, []);
  useEffect(() => {
    if (open) {
      input.current?.focus();
      return;
    }
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    // Resolve after Modal's cleanup closes the native dialog. Editing inputs may have unmounted on blur.
    const cell = sheet.current?.isConnected
      ? sheet.current.querySelector<HTMLElement>(
          '[aria-selected="true"] .master-cell',
        )
      : null;
    const target = origin.current?.isConnected
      ? origin.current
      : (cell ?? trigger.current);
    if (
      target &&
      !target.matches(":disabled") &&
      !target.closest("[hidden], [inert]")
    )
      target.focus({ preventScroll: true });
  }, [open]);
  const available = model.destinations;
  const paths = [...model.options.favorites, ...model.options.recent];
  const suggested = paths
    .flatMap((path) => available.find((item) => item.path === path) ?? [])
    .filter(
      (item, index, all) =>
        all.findIndex((other) => other.path === item.path) === index,
    );
  const items = query.trim()
    ? available.filter((item) =>
        normalize(`${item.label} ${item.detail}`).includes(
          normalize(query.trim()),
        ),
      )
    : suggested.length
      ? suggested
      : available;
  const dialog = open ? (
    <Modal
      title="Ir a una página"
      icon="search"
      closeLabel="Cerrar búsqueda"
      className="quick-navigation-modal"
      onClose={close}
    >
      <label className="quick-navigation-input">
        Buscar en tus accesos
        <input
          ref={input}
          value={query}
          maxLength={100}
          placeholder="Página o módulo…"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              event.currentTarget
                .closest("dialog")
                ?.querySelector<HTMLElement>(".quick-navigation-results a")
                ?.focus();
            } else if (event.key === "Enter" && items.length === 1) {
              event.preventDefault();
              event.currentTarget
                .closest("dialog")
                ?.querySelector<HTMLAnchorElement>(
                  ".quick-navigation-results a",
                )
                ?.click();
            }
          }}
        />
      </label>
      <p>
        Solo navegación autorizada. Elegir un resultado abre la página; no
        guarda, importa ni publica datos. Ctrl+K también funciona mientras
        editas.
      </p>
      {model.catalog.projection.busy && (
        <p role="status">Actualizando accesos a maestras…</p>
      )}
      <ul
        className="quick-navigation-results"
        aria-label="Resultados de navegación"
      >
        {items.map((item) => (
          <li key={item.path}>
            <Link
              to={item.path}
              onClick={() => close(false)}
              onKeyDown={(event) => {
                const links = Array.from(
                  event.currentTarget
                    .closest("ul")
                    ?.querySelectorAll<HTMLAnchorElement>("a") ?? [],
                );
                const index = links.indexOf(event.currentTarget);
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  links[
                    (index +
                      (event.key === "ArrowDown" ? 1 : -1) +
                      links.length) %
                      links.length
                  ]?.focus();
                }
              }}
            >
              <UiIcon name={item.icon} />
              <span>
                {item.label} <small>{item.detail}</small>
              </span>
              <UiIcon name="arrow" />
            </Link>
          </li>
        ))}
      </ul>
      {!items.length && (
        <p>No hay páginas autorizadas que coincidan. Prueba otro nombre.</p>
      )}
    </Modal>
  ) : null;
  return (
    <>
      <Tooltip text="Buscar páginas · Ctrl+K">
        <button
          className="shell-icon-button quick-navigation-trigger"
          ref={trigger}
          aria-label="Buscar páginas (Ctrl+K)"
          title="Buscar páginas · Ctrl+K"
          aria-haspopup="dialog"
          onClick={show}
        >
          <UiIcon name="search" />
        </button>
      </Tooltip>
      {dialog && (host.current ? createPortal(dialog, host.current) : dialog)}
    </>
  );
}
