import { useLayoutEffect, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";
import { UiIcon } from "../../shared/ui/UiIcon";
export function SidebarFlyout({
  id,
  title,
  trigger,
  onClose,
  children,
}: {
  id: string;
  title: string;
  trigger: RefObject<HTMLButtonElement | null>;
  onClose: (restore?: boolean) => void;
  children: React.ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const node = panel.current,
      button = trigger.current;
    if (!node || !button) return;
    const position = () => {
      const box = button.getBoundingClientRect();
      const width = Math.min(340, window.innerWidth - 32);
      node.style.width = `${width}px`;
      node.style.maxHeight = `${window.innerHeight - 32}px`;
      node.style.left = `${Math.max(16, Math.min(box.right + 12, window.innerWidth - width - 16))}px`;
      node.style.top = `${Math.max(16, Math.min(box.top, window.innerHeight - node.getBoundingClientRect().height - 16))}px`;
      node.style.visibility = "visible";
    };
    position();
    node.querySelector<HTMLElement>("a, button")?.focus();
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(position);
    observer?.observe(node);
    const outside = (event: Event) => {
      if (
        event.target instanceof Node &&
        !node.contains(event.target) &&
        !button.contains(event.target)
      )
        onClose(false);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    window.addEventListener("resize", position);
    document.addEventListener("scroll", position, true);
    return () => {
      observer?.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("resize", position);
      document.removeEventListener("scroll", position, true);
    };
  }, [trigger, onClose]);
  return createPortal(
    <section
      id={id}
      ref={panel}
      className="sidebar-flyout"
      role="dialog"
      aria-label={title}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose(true);
        }
        if (event.key === "Tab") {
          const nodes = Array.from(
            event.currentTarget.querySelectorAll<HTMLElement>(
              "a[href],button:not(:disabled)",
            ),
          );
          if (event.shiftKey && document.activeElement === nodes[0]) {
            event.preventDefault();
            nodes.at(-1)?.focus();
          } else if (
            !event.shiftKey &&
            document.activeElement === nodes.at(-1)
          ) {
            event.preventDefault();
            nodes[0]?.focus();
          }
        }
      }}
    >
      <header>
        <strong>{title}</strong>
        <button
          className="secondary"
          aria-label={`Cerrar ${title}`}
          onClick={() => onClose(true)}
        >
          <UiIcon name="close" />
        </button>
      </header>
      {children}
    </section>,
    document.body,
  );
}
