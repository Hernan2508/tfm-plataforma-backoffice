import {
  cloneElement,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type HTMLAttributes,
} from "react";
import { createPortal } from "react-dom";
export function NavigationTooltip({
  text,
  enabled,
  children,
}: {
  text: string;
  enabled: boolean;
  children: ReactElement<HTMLAttributes<HTMLElement>>;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const anchor = useRef<HTMLSpanElement>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open || !enabled || !anchor.current || !tooltip.current) return;
    const box = anchor.current.getBoundingClientRect(),
      node = tooltip.current;
    node.style.left = `${Math.max(16, Math.min(box.right + 10, window.innerWidth - node.getBoundingClientRect().width - 16))}px`;
    node.style.top = `${Math.max(16, Math.min(box.top, window.innerHeight - node.getBoundingClientRect().height - 16))}px`;
    node.style.visibility = "visible";
  }, [open, enabled]);
  return (
    <span
      className="navigation-hint"
      ref={anchor}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.preventDefault();
          setOpen(false);
        }
      }}
    >
      {cloneElement(children, {
        "aria-describedby": open && enabled ? id : undefined,
      })}
      {open &&
        enabled &&
        createPortal(
          <div
            className="navigation-tooltip"
            ref={tooltip}
            role="tooltip"
            id={id}
          >
            {text}
          </div>,
          document.body,
        )}
    </span>
  );
}
