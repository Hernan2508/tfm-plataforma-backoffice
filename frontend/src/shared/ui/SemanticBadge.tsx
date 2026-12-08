import { UiIcon, type IconName } from "./UiIcon";
import "./SemanticBadge.css";
export function SemanticBadge({
  label,
  tone,
  icon,
}: {
  label: string;
  tone: "success" | "error" | "warning" | "neutral" | "info";
  icon: IconName;
}) {
  return (
    <span className="semantic-badge" data-tone={tone}>
      <UiIcon name={icon} />
      {label}
    </span>
  );
}
export function UserStatusBadge({
  status,
}: {
  status: "active" | "pending" | "inactive";
}) {
  return (
    <SemanticBadge
      label={
        status === "active"
          ? "Activo"
          : status === "pending"
            ? "Pendiente"
            : "Inactivo"
      }
      tone={
        status === "active"
          ? "success"
          : status === "pending"
            ? "warning"
            : "neutral"
      }
      icon={
        status === "active" ? "check" : status === "pending" ? "clock" : "close"
      }
    />
  );
}
