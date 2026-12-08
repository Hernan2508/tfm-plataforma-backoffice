export function notificationTarget(url: unknown, canViewUsers = false) {
  if (typeof url !== "string") return undefined;
  return (canViewUsers &&
    (url === "/users" || url === "/users?tab=access-requests")) ||
    url === "/profile" ||
    /^\/masters\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/versions\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      url,
    )
    ? url
    : undefined;
}
