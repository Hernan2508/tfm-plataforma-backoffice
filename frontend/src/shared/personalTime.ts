export const personalTimeZones = [
  { id: "America/Lima", label: "Lima (Perú)" },
  { id: "America/Bogota", label: "Bogotá (Colombia)" },
  { id: "America/Mexico_City", label: "Ciudad de México" },
  { id: "America/Santiago", label: "Santiago (Chile)" },
  { id: "Europe/Madrid", label: "Madrid (España)" },
  { id: "UTC", label: "UTC" },
] as const;
export const cleanPersonalTimeZone = (value: unknown) =>
  personalTimeZones.some((zone) => zone.id === value)
    ? String(value)
    : "America/Lima";
export function personalDate(
  value: string | null | undefined,
  timeZone = "America/Lima",
) {
  if (!value || !Number.isFinite(Date.parse(value))) return "No disponible";
  return new Intl.DateTimeFormat("es-PE", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: cleanPersonalTimeZone(timeZone),
  }).format(new Date(value));
}
