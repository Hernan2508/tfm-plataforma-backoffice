import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLoad } from "../../shared/hooks/useLoad";
import { membershipRoleLabel } from "../../shared/ui/UserAreas";
import { UiIcon } from "../../shared/ui/UiIcon";
import { IdentityAvatar } from "../../shared/ui/IdentityAvatar";
import { mastersApi } from "./api";
export type ResponsibilityCandidate = Awaited<
  ReturnType<typeof mastersApi.responsibilityCandidates>
>["results"][number];
export function MasterResponsibilityPicker({
  masterId,
  context,
  disabled,
  selected,
  onChange,
}: {
  masterId: string;
  context: string;
  disabled: boolean;
  selected?: ResponsibilityCandidate;
  onChange: (value?: ResponsibilityCandidate) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const id = useId();
  const candidates = useLoad(
    JSON.stringify([
      "master-responsibility-candidates",
      context,
      masterId,
      page,
      search,
      open,
    ]),
    (signal) =>
      open
        ? mastersApi.responsibilityCandidates(masterId, page, search, signal)
        : Promise.resolve(undefined),
  );
  const people = candidates.data?.results ?? [];
  const waiting = candidates.busy || draft.trim() !== search;
  const unavailable = waiting || !!candidates.error;
  useEffect(() => {
    if (!open || draft.trim() === search) return;
    const timer = window.setTimeout(() => {
      setSearch(draft.trim());
      setPage(1);
      setActive(0);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [draft, open, search]);
  useEffect(() => {
    popup.current
      ?.querySelector<HTMLElement>(`[id="${id}-option-${active}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [active, id, people.length]);
  useLayoutEffect(() => {
    if (!open || !input.current || !popup.current) return;
    const anchor = input.current;
    const panel = popup.current;
    function position() {
      const box = anchor.getBoundingClientRect();
      const dialog = anchor.closest("dialog")?.getBoundingClientRect();
      const left = Math.max(16, (dialog?.left ?? 0) + 16);
      const right = Math.min(
        window.innerWidth - 16,
        (dialog?.right ?? window.innerWidth) - 16,
      );
      const top = Math.max(16, (dialog?.top ?? 0) + 16);
      const bottom = Math.min(
        window.innerHeight - 16,
        (dialog?.bottom ?? window.innerHeight) - 16,
      );
      const below = bottom - box.bottom - 6;
      const above = box.top - top - 6;
      const useBelow = below >= 220 || below >= above;
      panel.style.width = `${Math.min(Math.max(280, box.width), Math.max(1, right - left))}px`;
      panel.style.maxHeight = `${Math.max(44, useBelow ? below : above)}px`;
      const size = panel.getBoundingClientRect();
      panel.style.left = `${Math.max(left, Math.min(box.left, right - size.width))}px`;
      panel.style.top = `${Math.max(top, Math.min(useBelow ? box.bottom + 6 : box.top - size.height - 6, bottom - size.height))}px`;
      panel.style.visibility = "visible";
    }
    function outside(event: Event) {
      if (
        event.target instanceof Node &&
        !panel.contains(event.target) &&
        !anchor.parentElement?.contains(event.target)
      )
        setOpen(false);
    }
    position();
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(position);
    observer?.observe(panel);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    document.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    return () => {
      observer?.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
    };
  }, [open]);
  function show() {
    if (!disabled && !open) {
      setDraft("");
      setSearch("");
      setPage(1);
      setActive(0);
      setOpen(true);
    }
  }
  function choose(person: ResponsibilityCandidate) {
    onChange(person);
    setOpen(false);
    input.current?.focus({ preventScroll: true });
  }
  return (
    <div className="master-person-picker">
      <label htmlFor={id}>Persona a designar</label>
      <div className="master-person-input">
        <input
          ref={input}
          id={id}
          role="combobox"
          aria-describedby={`${id}-help`}
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={`${id}-list`}
          aria-activedescendant={
            open && people[active] && !unavailable
              ? `${id}-option-${active}`
              : undefined
          }
          autoComplete="off"
          placeholder="Selecciona o busca una persona"
          value={
            open
              ? draft
              : selected
                ? `${selected.display_name} · ${membershipRoleLabel(selected.role)}`
                : ""
          }
          maxLength={150}
          disabled={disabled}
          onFocus={show}
          onClick={show}
          onChange={(event) => {
            onChange(undefined);
            setDraft(event.target.value);
            setOpen(true);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && open) {
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
            } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              if (!open) show();
              else
                setActive((value) =>
                  Math.max(
                    0,
                    Math.min(
                      people.length - 1,
                      value + (event.key === "ArrowDown" ? 1 : -1),
                    ),
                  ),
                );
            } else if (event.key === "Enter" && open) {
              event.preventDefault();
              event.stopPropagation();
              if (!unavailable && people[active]) choose(people[active]);
            } else if (
              open &&
              (event.key === "PageDown" || event.key === "PageUp")
            ) {
              event.preventDefault();
              if (
                !unavailable &&
                (event.key === "PageDown"
                  ? candidates.data?.next
                  : candidates.data?.previous)
              ) {
                setPage((value) =>
                  event.key === "PageDown" ? value + 1 : Math.max(1, value - 1),
                );
                setActive(0);
              }
            } else if (event.key === "Tab") setOpen(false);
          }}
        />
        <button
          type="button"
          className="secondary"
          disabled={disabled}
          aria-label="Abrir personas candidatas"
          onClick={() => {
            show();
            input.current?.focus({ preventScroll: true });
          }}
        >
          <UiIcon name="chevron" />
        </button>
      </div>
      <p id={`${id}-help`} className="master-person-hint">
        Flechas y Enter para elegir. AvPág/RePág cambian de página.
      </p>
      {selected && (
        <p className="master-person-selected">
          <IdentityAvatar name={selected.display_name} />
          <span className="master-person-copy">
            <strong>{selected.display_name}</strong>
            <span>{membershipRoleLabel(selected.role)}</span>
          </span>
          <UiIcon name="check" />
        </p>
      )}
      {open &&
        input.current &&
        createPortal(
          <div ref={popup} className="master-person-dropdown">
            <div
              className="master-person-status"
              role={candidates.error ? "alert" : "status"}
            >
              {candidates.error ||
                (waiting
                  ? "Cargando personas…"
                  : `${candidates.data?.count ?? 0} personas disponibles`)}
            </div>
            {candidates.error && (
              <button
                type="button"
                className="secondary"
                onClick={candidates.reload}
              >
                <UiIcon name="audit" />
                Reintentar candidatos
              </button>
            )}
            <div
              id={`${id}-list`}
              role="listbox"
              aria-label="Personas del área de la maestra"
              className="master-person-options"
            >
              {people.map((person, index) => (
                <button
                  type="button"
                  role="option"
                  aria-label={`${person.display_name} · ${membershipRoleLabel(person.role)}`}
                  tabIndex={-1}
                  id={`${id}-option-${index}`}
                  key={person.id}
                  aria-selected={selected?.id === person.id}
                  disabled={unavailable}
                  data-active={index === active || undefined}
                  onPointerDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => choose(person)}
                >
                  <IdentityAvatar name={person.display_name} />
                  <span className="master-person-copy">
                    <strong>{person.display_name}</strong>
                    <span>{membershipRoleLabel(person.role)}</span>
                  </span>
                  {selected?.id === person.id && <UiIcon name="check" />}
                </button>
              ))}
            </div>
            {!waiting && !candidates.error && !people.length && (
              <p>
                No hay candidatos activos que coincidan en el área de esta
                maestra.
              </p>
            )}
            <div className="master-person-pagination">
              <button
                type="button"
                className="secondary"
                disabled={waiting || !candidates.data?.previous}
                onClick={() => {
                  setPage((value) => Math.max(1, value - 1));
                  setActive(0);
                }}
              >
                Anterior
              </button>
              <span>Página {page}</span>
              <button
                type="button"
                className="secondary"
                disabled={waiting || !candidates.data?.next}
                onClick={() => {
                  setPage((value) => value + 1);
                  setActive(0);
                }}
              >
                Siguiente
              </button>
            </div>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                onChange(undefined);
                setDraft("");
                setSearch("");
                setPage(1);
                setActive(0);
                input.current?.focus({ preventScroll: true });
              }}
            >
              Limpiar selección y búsqueda
            </button>
          </div>,
          input.current.closest("dialog") ?? document.body,
        )}
    </div>
  );
}
