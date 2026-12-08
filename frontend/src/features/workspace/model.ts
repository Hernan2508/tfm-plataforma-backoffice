import type { IconName } from "../../shared/ui/UiIcon";
export type WorkspaceSection = {
  id: string;
  label: string;
  path: string;
  icon: IconName;
  status: string;
  allowed: boolean;
  detail: string;
  links: { path: string; label: string; detail: string; icon: IconName }[];
};
