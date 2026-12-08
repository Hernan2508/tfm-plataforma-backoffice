import type { ReactNode } from "react";
import type { User } from "../../shared/api/accessClient";
export type AccountModalMode = "view" | "edit" | "archive" | "permissions";
export type AccountPermissionsContext = {
  user: User;
  onBusy: (busy: boolean) => void;
  onDirty: (dirty: boolean) => void;
  onChanged: (user?: User) => Promise<void>;
  onDenied: () => void;
  onMessage?: (message: string) => void;
};
export type AccountPermissionsRenderer = (
  context: AccountPermissionsContext,
) => ReactNode;
