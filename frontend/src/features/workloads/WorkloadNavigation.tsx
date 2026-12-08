import { NavLink } from "react-router";
import { UiIcon } from "../../shared/ui/UiIcon";

export function WorkloadNavigation() {
  return (
    <nav className="pretemporal-module" aria-label="Cargas de trabajo">
      <NavLink to="/workloads/pretemporal">
        <UiIcon name="upload" />
        Pretemporal
      </NavLink>
      <NavLink to="/workloads/reports">
        <UiIcon name="layers" />
        Cargas de Trabajo
      </NavLink>
    </nav>
  );
}
