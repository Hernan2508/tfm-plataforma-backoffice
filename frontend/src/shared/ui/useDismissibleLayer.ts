import { useEffect, type RefObject } from "react";

export function useDismissibleLayer(
  open: boolean,
  container: RefObject<HTMLElement | null>,
  initialFocus: RefObject<HTMLElement | null>,
  close: () => void,
) {
  useEffect(() => {
    if (!open) return;
    initialFocus.current?.focus();
    const outside = (event: MouseEvent) => {
      if (container.current && event.composedPath().includes(container.current))
        return;
      if (
        event.target instanceof Node &&
        !container.current?.contains(event.target)
      )
        close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    };
    document.addEventListener("click", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("click", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open, container, initialFocus, close]);
}
