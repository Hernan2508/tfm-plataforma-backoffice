import { useEffect, useRef, useState, type FocusEvent } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { UiIcon, type IconName } from "./UiIcon";
import "./TableActions.css";
import { revealFocusedControl } from "./revealFocusedControl";
export type ActionTone = "view" | "manage" | "edit" | "remove";
export type ActionLegendItem = {
  icon: IconName;
  label: string;
  tone: ActionTone;
};
export function TableIconAction({
  icon,
  label,
  tone,
  title = label,
  to,
  disabled = false,
  describedBy,
  onClick,
}: ActionLegendItem & {
  title?: string;
  to?: string;
  disabled?: boolean;
  describedBy?: string;
  onClick?: () => void;
}) {
  const [anchor, setAnchor] = useState<HTMLElement>();
  const tooltip = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!anchor) return;
    function position() {
      const node = tooltip.current;
      if (!node || !anchor?.isConnected) return;
      const box = anchor.getBoundingClientRect();
      const dialog = anchor.closest("dialog")?.getBoundingClientRect();
      const left = Math.max(8, (dialog?.left ?? 0) + 8);
      const right = Math.min(
        window.innerWidth - 8,
        (dialog?.right ?? window.innerWidth) - 8,
      );
      const top = Math.max(8, (dialog?.top ?? 0) + 8);
      const bottom = Math.min(
        window.innerHeight - 8,
        (dialog?.bottom ?? window.innerHeight) - 8,
      );
      node.style.maxWidth = `${Math.max(1, Math.min(240, right - left))}px`;
      const size = node.getBoundingClientRect();
      node.style.left = `${Math.max(left, Math.min(box.right - size.width, right - size.width))}px`;
      const above = box.top - size.height - 8;
      node.style.top = `${Math.max(top, Math.min(above >= top ? above : box.bottom + 8, bottom - size.height))}px`;
      node.style.visibility = "visible";
    }
    position();
    window.addEventListener("resize", position);
    document.addEventListener("scroll", position, true);
    return () => {
      window.removeEventListener("resize", position);
      document.removeEventListener("scroll", position, true);
    };
  }, [anchor]);
  function focus(event: FocusEvent<HTMLElement>) {
    revealFocusedControl(event.currentTarget);
    if (event.currentTarget.matches(":focus-visible"))
      setAnchor(event.currentTarget);
  }
  const attributes = {
    className: `table-icon-action action-tone-${tone}`,
    "aria-label": label,
    title,
    "data-tooltip": title,
    "data-icon": icon,
    "aria-describedby": describedBy,
    onFocus: focus,
    onBlur: () => setAnchor(undefined),
  };
  const action = to ? (
    <Link {...attributes} to={to}>
      <UiIcon name={icon} />
    </Link>
  ) : (
    <button {...attributes} type="button" disabled={disabled} onClick={onClick}>
      <UiIcon name={icon} />
    </button>
  );
  return (
    <>
      {action}
      {anchor &&
        createPortal(
          <span
            ref={tooltip}
            className="table-action-tooltip"
            aria-hidden="true"
          >
            {title}
          </span>,
          anchor.closest("dialog") ?? document.body,
        )}
    </>
  );
}
export function TableActionLegend({ items }: { items: ActionLegendItem[] }) {
  return (
    <div className="table-action-legend">
      <span>Acciones según tus permisos:</span>
      <ul aria-label="Leyenda de acciones">
        {items.map((item) => (
          <li key={item.label}>
            <span
              className={`table-action-sample action-tone-${item.tone}`}
              data-icon={item.icon}
            >
              <UiIcon name={item.icon} />
            </span>
            {item.label}
          </li>
        ))}
      </ul>
    </div>
  );
}
