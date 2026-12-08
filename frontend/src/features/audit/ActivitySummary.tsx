import { Select } from "../../shared/ui/forms";
import { useDismissibleLayer } from "../../shared/ui/useDismissibleLayer";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { SummaryCards } from "../../shared/ui/SummaryCards";
import { SectionHeading } from "../../shared/ui/SectionHeading";
import type { ActivitySummary as Summary } from "./model";
import { actionLabel, outcomeLabel } from "./activityLabels";
import {
  knownOutcomes,
  primaryOutcomes,
  otherOutcomeId,
  outcomeItems,
} from "./activityPresentation";
export function ActivitySummary({
  summary,
  selectedOutcome,
  onOutcome,
  onAction,
  onDay,
  pending = false,
  updating = false,
  skeleton = false,
}: {
  summary?: Summary;
  pending?: boolean;
  updating?: boolean;
  skeleton?: boolean;
  selectedOutcome: string;
  onOutcome: (outcome: string) => void;
  onAction: (action: string) => void;
  onDay: (day: string) => void;
}) {
  const largest = Math.max(
    1,
    ...(summary?.by_day.map((row) => row.count) ?? []),
  );
  const [showOther, setShowOther] = useState(false);
  const [otherSelection, setOtherSelection] = useState("");
  const resultRegion = useRef<HTMLDivElement>(null);
  const initialOther = useRef<HTMLDivElement>(null);
  const dialogId = useId();
  const otherCodes = [
    ...new Set([
      ...knownOutcomes.filter(
        (code) =>
          !primaryOutcomes.includes(code as (typeof primaryOutcomes)[number]),
      ),
      ...(summary?.by_outcome
        .map((row) => row.outcome)
        .filter(
          (code) =>
            !primaryOutcomes.includes(code as (typeof primaryOutcomes)[number]),
        ) ?? []),
    ]),
  ];
  const closeOther = useCallback(() => {
    setShowOther(false);
    resultRegion.current
      ?.querySelector<HTMLButtonElement>('[data-summary-id="__other__"]')
      ?.focus();
  }, []);
  useDismissibleLayer(showOther, resultRegion, initialOther, closeOther);
  useEffect(() => {
    if (showOther)
      initialOther.current?.querySelector<HTMLElement>("select")?.focus();
  }, [showOther]);
  const [showAll, setShowAll] = useState(false);
  const actions = [...(summary?.by_action ?? [])].sort(
    (a, b) => b.count - a.count || a.action.localeCompare(b.action),
  );
  const visibleActions = showAll ? actions : actions.slice(0, 6);
  return (
    <section className="card activity-summary" aria-busy={pending || updating}>
      <SectionHeading
        icon="chart"
        title="Resumen del periodo"
        detail="Totales del conjunto autorizado y filtrado, antes de paginar. Selecciona un resultado, acción o día para explorar."
      />
      <p className="muted">Zona horaria: Perú (America/Lima)</p>
      <div className="activity-results-region" ref={resultRegion}>
        <SummaryCards
          label="Resultados de actividad"
          selected={
            selectedOutcome &&
            !primaryOutcomes.includes(
              selectedOutcome as (typeof primaryOutcomes)[number],
            )
              ? otherOutcomeId
              : selectedOutcome
          }
          onSelect={(value) => {
            if (value === otherOutcomeId) {
              setOtherSelection(
                selectedOutcome &&
                  !primaryOutcomes.includes(
                    selectedOutcome as (typeof primaryOutcomes)[number],
                  )
                  ? selectedOutcome
                  : otherCodes[0] || "",
              );
              setShowOther(true);
            } else {
              setShowOther(false);
              onOutcome(value);
            }
          }}
          pending={pending}
          updating={updating}
          items={outcomeItems(summary?.by_outcome, summary?.total).map(
            (item) =>
              item.id === otherOutcomeId
                ? { ...item, dialogId, expanded: showOther }
                : item,
          )}
        />
        {showOther && (
          <section
            id={dialogId}
            role="dialog"
            aria-label="Otros resultados"
            className="activity-other-outcomes"
          >
            <div ref={initialOther}>
              <Select
                name="other_outcome"
                label="Resultado adicional"
                value={otherSelection}
                onChange={setOtherSelection}
              >
                {otherCodes.map((code) => (
                  <option key={code} value={code}>
                    {outcomeLabel(code)}
                  </option>
                ))}
              </Select>
            </div>
            <p>Elige un resultado concreto para filtrar los registros.</p>
            <details>
              <summary>Código del resultado seleccionado</summary>
              <code>{otherSelection}</code>
            </details>
            <div className="period-shortcuts">
              <button
                type="button"
                disabled={pending || !otherSelection}
                onClick={() => {
                  closeOther();
                  onOutcome(otherSelection);
                }}
              >
                Aplicar resultado
              </button>
              <button type="button" className="secondary" onClick={closeOther}>
                Cerrar
              </button>
            </div>
          </section>
        )}
      </div>
      <div
        className={`activity-summary-grid${skeleton ? " is-pending" : ""}`}
        aria-hidden={pending || undefined}
      >
        <div>
          <h3>Por día</h3>
          <div className="activity-bars">
            {summary?.by_day.map((row) => (
              <button
                className="activity-bar"
                key={row.date}
                onClick={() => {
                  if (!pending) onDay(row.date);
                }}
                aria-disabled={pending || undefined}
                tabIndex={pending ? -1 : undefined}
                type="button"
              >
                <span>{row.date}</span>
                <span className="activity-bar-track" aria-hidden="true">
                  <span style={{ width: `${(row.count / largest) * 100}%` }} />
                </span>
                <strong>{row.count}</strong>
              </button>
            ))}
          </div>
          {!summary?.by_day.length && !pending && (
            <p className="muted">Sin actividad en este periodo.</p>
          )}
        </div>
        <div>
          <h3>Por acción</h3>
          <div className="activity-action-list">
            {visibleActions.map((row) => (
              <button
                type="button"
                className="secondary"
                key={row.action}
                onClick={() => {
                  if (!pending) onAction(row.action);
                }}
                aria-disabled={pending || undefined}
                tabIndex={pending ? -1 : undefined}
              >
                <span>{actionLabel(row.action)}</span>
                <strong>{row.count}</strong>
              </button>
            ))}
          </div>
          {actions.length > 6 && (
            <button
              type="button"
              className="secondary activity-actions-toggle"
              aria-expanded={showAll}
              onClick={() => {
                if (!pending) setShowAll((value) => !value);
              }}
              tabIndex={pending ? -1 : undefined}
            >
              {showAll ? "Ver menos" : "Ver todas las acciones"}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
