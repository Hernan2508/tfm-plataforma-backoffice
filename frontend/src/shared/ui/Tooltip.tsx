import {
  cloneElement,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactElement,
} from "react";
import { createPortal } from "react-dom";
import "./Tooltip.css";

export function Tooltip({
  text,
  children,
}: {
  text: string;
  children: ReactElement<
    HTMLAttributes<HTMLElement> & { "aria-expanded"?: boolean }
  >;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const id = useId();
  const visible = open && children.props["aria-expanded"] !== true;
  useLayoutEffect(() => {
    if (!visible) return;
    const place = () => {
      if (!anchor.current || !tip.current) return;
      const box = anchor.current.getBoundingClientRect();
      const node = tip.current;
      const bounds = node.getBoundingClientRect();
      node.style.left = `${Math.max(12, Math.min(box.left + (box.width - bounds.width) / 2, window.innerWidth - bounds.width - 12))}px`;
      node.style.top = `${Math.max(12, box.bottom + 10 + bounds.height <= window.innerHeight - 12 ? box.bottom + 10 : box.top - bounds.height - 10)}px`;
      node.style.visibility = "visible";
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [visible, text]);
  const description =
    [children.props["aria-describedby"], visible ? id : undefined]
      .filter(Boolean)
      .join(" ") || undefined;
  return (
    <span
      className="workspace-tooltip-anchor"
      ref={anchor}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      onPointerDown={() => setOpen(false)}
      onKeyDown={(event) => {
        if (event.key === "Escape") setOpen(false);
      }}
    >
      {cloneElement(children, {
        "aria-describedby": description,
        title: undefined,
      })}
      {visible &&
        createPortal(
          <div ref={tip} id={id} role="tooltip" className="workspace-tooltip">
            {text}
          </div>,
          anchor.current?.closest("dialog[open]") ?? document.body,
        )}
    </span>
  );
}
