import { useEffect, type KeyboardEvent, type RefObject } from "react";
function available(node: HTMLElement, dialog: HTMLDialogElement) {
  if (node.closest("[hidden], [inert]") || node.closest("dialog") !== dialog)
    return false;
  for (
    let parent: HTMLElement | null = node;
    parent && parent !== dialog;
    parent = parent.parentElement
  ) {
    if (
      getComputedStyle(parent).display === "none" ||
      getComputedStyle(parent).visibility === "hidden"
    )
      return false;
    if (
      parent.tagName === "DETAILS" &&
      !(parent as HTMLDetailsElement).open &&
      !Array.from(parent.children)
        .find((child) => child.tagName === "SUMMARY")
        ?.contains(node)
    )
      return false;
  }
  return true;
}
export function dialogControls(dialog: HTMLDialogElement) {
  return Array.from(
    dialog.querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, a[href], [tabindex="0"]',
    ),
  )
    .filter((node) => available(node, dialog))
    .sort((left, right) =>
      left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING
        ? -1
        : 1,
    );
}
export function trapDialogTab(event: KeyboardEvent<HTMLDialogElement>) {
  if (event.key !== "Tab") return;
  const nodes = dialogControls(event.currentTarget);
  const first = nodes[0];
  const last = nodes.at(-1);
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last?.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first?.focus();
  }
}
export function useDialogFocus(
  dialog: RefObject<HTMLDialogElement | null>,
  restoreFocus?: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    const node = dialog.current;
    const previous =
      restoreFocus?.current ?? (document.activeElement as HTMLElement | null);
    if (!node) return;
    node.dataset.modalLayer = Array.from(
      document.querySelectorAll("dialog[open]"),
    ).some((other) => other !== node)
      ? "nested"
      : "root";
    if (typeof node.showModal === "function") node.showModal();
    else node.setAttribute("open", "");
    dialogControls(node)[0]?.focus();
    return () => {
      const restore =
        document.activeElement === document.body ||
        node.contains(document.activeElement);
      if (typeof node.close === "function") node.close();
      if (!restore) return;
      const previousDialog = previous?.closest<HTMLDialogElement>("dialog");
      const closed = previous?.closest<HTMLDetailsElement>(
        "details:not([open])",
      );
      if (
        previous?.isConnected &&
        previous !== document.body &&
        !previous.matches(":disabled") &&
        !previous.closest("[hidden], [inert]") &&
        (!previousDialog || previousDialog.open) &&
        (!closed ||
          closed.querySelector(":scope > summary")?.contains(previous))
      )
        previous.focus({ preventScroll: true });
      else {
        const heading = document.querySelector<HTMLElement>("#content h1");
        if (heading) {
          heading.tabIndex = -1;
          heading.focus({ preventScroll: true });
        }
      }
    };
  }, [dialog, restoreFocus]);
}
