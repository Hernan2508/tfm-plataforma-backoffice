import { UiIcon } from "../../shared/ui/UiIcon";
export function NotificationPurpose({ target }: { target: unknown }) {
  const review = target === "/users?tab=access-requests";
  return (
    <span className="notification-purpose">
      <UiIcon name={review ? "clock" : "bell"} />
      {review ? "Revisar estado de la solicitud" : "Aviso informativo"}
    </span>
  );
}
