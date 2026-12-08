export const monthNames = [
  "Enero",
  "Febrero",
  "Marzo",
  "Abril",
  "Mayo",
  "Junio",
  "Julio",
  "Agosto",
  "Septiembre",
  "Octubre",
  "Noviembre",
  "Diciembre",
];
type PeriodGranularity = "month" | "day";

export function periodLabel(period: string) {
  const [year, month, day] = period.split("-");
  const name = monthNames[Number(month) - 1];
  if (!name) return period;
  return day
    ? `${Number(day)} de ${name.toLowerCase()} de ${year}`
    : `${name} ${year}`;
}

export function currentLimaPeriod(
  granularity: PeriodGranularity = "month",
  now = new Date(),
) {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "America/Lima",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const find = (type: "year" | "month" | "day") =>
    parts.find((part) => part.type === type)!.value;
  const month = `${find("year")}-${find("month")}`;
  return granularity === "day" ? `${month}-${find("day")}` : month;
}

export function validDailyPeriod(period: string) {
  if (
    !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(period) ||
    period.startsWith("0000-")
  )
    return false;
  const parsed = new Date(`${period}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.valueOf()) &&
    parsed.toISOString().slice(0, 10) === period
  );
}

export function documentPeriodLabel(period: string) {
  return validDailyPeriod(period) ? periodLabel(period) : period;
}
