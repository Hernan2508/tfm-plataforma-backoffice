import { outcomeLabel } from "./activityLabels";
import type { IconName } from "../../shared/ui/UiIcon";
import type { SummaryItem } from "../../shared/ui/SummaryCards";
export function activityDate(value: string) {
  return new Date(value).toLocaleString("es-PE", { timeZone: "America/Lima" });
}
export const knownOutcomes = [
  "success",
  "sent",
  "accepted",
  "queued",
  "pending",
  "ignored",
  "denied",
  "permission_denied",
  "not_authenticated",
  "session_expired",
  "authentication_failed",
  "rate_limited",
  "csrf_failed",
  "payload_unavailable",
  "failed",
] as const;
export function outcomePresentation(code: string): {
  icon: IconName;
  tone: NonNullable<SummaryItem["tone"]>;
} {
  if (["success", "sent"].includes(code))
    return { icon: "check", tone: "success" };
  if (["accepted", "queued", "pending", "payload_unavailable"].includes(code))
    return { icon: "clock", tone: "warning" };
  if (
    knownOutcomes.includes(code as (typeof knownOutcomes)[number]) &&
    code !== "ignored"
  )
    return { icon: "close", tone: "error" };
  return { icon: "clock", tone: "neutral" };
}
export const primaryOutcomes = [
  "success",
  "denied",
  "accepted",
  "queued",
  "ignored",
  "failed",
] as const;
export const otherOutcomeId = "__other__";
export function outcomeItems(
  rows: { outcome: string; count: number }[] | undefined,
  total: number | undefined,
): SummaryItem[] {
  const counts = new Map(rows?.map((row) => [row.outcome, row.count]));
  const otherCount = rows
    ?.filter(
      (row) =>
        !primaryOutcomes.includes(
          row.outcome as (typeof primaryOutcomes)[number],
        ),
    )
    .reduce((sum, row) => sum + row.count, 0);
  return [
    {
      id: "",
      label: "Todos los resultados",
      count: total,
      icon: "audit",
      tone: "neutral",
    },
    ...primaryOutcomes.map((code) => ({
      id: code,
      label: outcomeLabel(code),
      count: rows === undefined ? undefined : (counts.get(code) ?? 0),
      ...outcomePresentation(code),
    })),
    {
      id: otherOutcomeId,
      label: "Otros resultados",
      count: otherCount,
      icon: "clock",
      tone: "neutral",
    },
  ];
}
