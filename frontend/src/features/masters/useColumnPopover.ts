import {
  useId,
  useLayoutEffect,
  useRef,
  type Dispatch,
  type SetStateAction,
} from "react";
export function useColumnPopover(
  open: boolean,
  setOpen: Dispatch<SetStateAction<boolean>>,
  width = 320,
) {
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const id = useId();
  function close(restore = true) {
    setOpen(false);
    if (restore && trigger.current?.isConnected)
      trigger.current.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    if (!open) return;
    const button = trigger.current;
    const node = popup.current;
    if (!button || !node) return;
    function position() {
      if (!button || !node) return;
      const bounds = button.getBoundingClientRect();
      const dialog = button.closest("dialog")?.getBoundingClientRect();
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
      node.style.width = `${Math.min(width, Math.max(1, right - left))}px`;
      node.style.maxHeight = `${Math.max(44, bottom - top)}px`;
      const size = node.getBoundingClientRect();
      node.style.left = `${Math.max(left, Math.min(bounds.right - size.width, right - size.width))}px`;
      node.style.top = `${Math.max(top, Math.min(bounds.bottom + 6 + size.height <= bottom ? bounds.bottom + 6 : bounds.top - size.height - 6, bottom - size.height))}px`;
      node.style.visibility = "visible";
    }
    function outside(event: Event) {
      if (
        event.target instanceof Node &&
        !node?.contains(event.target) &&
        !button?.contains(event.target)
      ) {
        setOpen(false);
        if (
          event.type === "pointerdown" &&
          event.target instanceof HTMLElement &&
          !event.target.closest(
            "button, input, select, textarea, a[href], [tabindex]",
          )
        )
          button?.focus({ preventScroll: true });
      }
    }
    position();
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(position);
    observer?.observe(node);
    node
      .querySelector<HTMLInputElement>("input")
      ?.focus({ preventScroll: true });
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
  }, [open, width, setOpen]);
  return { trigger, popup, id, close };
}
