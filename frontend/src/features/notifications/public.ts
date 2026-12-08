import { useNotifications } from "./NotificationContext";
// Profile can revalidate the authenticated person's inbox; no API or read mutations cross this boundary.
export function useProfileNotifications() {
  const { refreshAfterOperation } = useNotifications();
  return { refreshAfterOperation };
}
