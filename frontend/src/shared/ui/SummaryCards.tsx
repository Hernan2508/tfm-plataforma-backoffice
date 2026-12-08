import { UiIcon, type IconName } from "./UiIcon";
import "./SummaryCards.css";
export type SummaryItem = {
  id: string;
  label: string;
  count?: number;
  icon: IconName;
  tone?: "success" | "error" | "warning" | "neutral";
  dialogId?: string;
  expanded?: boolean;
};
export function SummaryCards({
  label,
  items,
  selected,
  onSelect,
  pending = false,
  updating = false,
}: {
  label: string;
  items: SummaryItem[];
  selected: string;
  onSelect: (id: string) => void;
  pending?: boolean;
  updating?: boolean;
}) {
  return (
    <div
      className="summary-cards"
      role="group"
      aria-label={label}
      aria-busy={updating || pending}
      aria-description={
        updating
          ? "Cifras de la consulta anterior mientras se actualizan los filtros."
          : undefined
      }
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          className="summary-card"
          data-tone={item.tone}
          data-summary-id={item.id}
          aria-haspopup={item.dialogId ? "dialog" : undefined}
          aria-expanded={item.dialogId ? item.expanded : undefined}
          aria-controls={item.expanded ? item.dialogId : undefined}
          aria-label={`${item.label}: ${pending || item.count === undefined ? "Actualizando" : item.count.toLocaleString("es-PE")}`}
          aria-disabled={pending || updating || undefined}
          aria-pressed={selected === item.id}
          onClick={() => {
            if (!pending && !updating) onSelect(item.id);
          }}
        >
          <UiIcon name={item.icon} />
          <span>
            <small>{item.label}</small>
            <strong>
              {pending || item.count === undefined
                ? "—"
                : item.count.toLocaleString("es-PE")}
            </strong>
          </span>
        </button>
      ))}
    </div>
  );
}
