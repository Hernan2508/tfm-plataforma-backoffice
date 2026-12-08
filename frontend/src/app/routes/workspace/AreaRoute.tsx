import { lazy } from "react";
import { useWorkspaceNavigation } from "../../layout/WorkspaceNavigation";
import { Denied } from "../../../shared/ui/feedback";

const WorkspacePage = lazy(() =>
  import("../../../features/workspace/WorkspacePage").then((module) => ({
    default: module.WorkspacePage,
  })),
);

export function AreaRoute({ section }: { section: string }) {
  const navigation = useWorkspaceNavigation();
  return navigation.sections.some((item) => item.id === section) ? (
    <WorkspacePage section={section} sections={navigation.sections} />
  ) : (
    <Denied />
  );
}
