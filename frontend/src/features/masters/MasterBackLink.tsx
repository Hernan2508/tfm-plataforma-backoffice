import { Link } from "react-router";
import { UiIcon } from "../../shared/ui/UiIcon";
export function MasterBackLink({ masterId }: { masterId: string }) {
  return (
    <Link className="master-back-link" to={`/masters/${masterId}`}>
      <UiIcon name="arrow" />
      Volver a la maestra
    </Link>
  );
}
