const dayKey = (date: Date) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Lima",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
export function notificationGroups<T extends { created_at: string }>(
  items: T[],
  now = new Date(),
) {
  const today = dayKey(now);
  const yesterday = dayKey(
    new Date(new Date(`${today}T12:00:00-05:00`).getTime() - 86_400_000),
  );
  const groups = [
    { label: "Hoy", items: [] as T[] },
    { label: "Ayer", items: [] as T[] },
    { label: "Anteriores", items: [] as T[] },
  ];
  for (const item of items) {
    const date = new Date(item.created_at);
    const key = Number.isFinite(date.getTime()) ? dayKey(date) : "";
    groups[key === today ? 0 : key === yesterday ? 1 : 2].items.push(item);
  }
  return groups.filter((group) => group.items.length);
}
export function notificationTime(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("es-PE", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "America/Lima",
      }).format(date)
    : "Fecha no disponible";
}
