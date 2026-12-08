import { useEffect } from "react";
import { useBlocker } from "react-router";
import type { RefObject } from "react";
import {
  MasterPendingDialog,
  type PendingMasterActions,
} from "./pendingMasterChanges";
export function useUnsavedMasterCell(
  dirty: boolean,
  actions: RefObject<PendingMasterActions | undefined>,
) {
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty &&
      (currentLocation.pathname !== nextLocation.pathname ||
        currentLocation.search !== nextLocation.search),
  );
  useEffect(() => {
    if (!dirty) return;
    const unload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", unload);
    return () => window.removeEventListener("beforeunload", unload);
  }, [dirty]);
  return blocker.state === "blocked" ? (
    <MasterPendingDialog
      actions={actions}
      onStay={() => blocker.reset()}
      onContinue={() => blocker.proceed()}
    />
  ) : null;
}
