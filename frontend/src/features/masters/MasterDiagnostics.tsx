import { diagnosticText, diagnosticSuggestion } from "./diagnosticText";
import { SemanticBadge } from "../../shared/ui/SemanticBadge";
import type { Diagnostic } from "./model";
export function MasterDiagnostics({ items }: { items: Diagnostic[] }) {
  return (
    <section aria-label="Diagnósticos" className="master-diagnostics">
      {items.length > 0 && (
        <p>
          La hoja permite localizar las incidencias de las filas cargadas. Si
          una referencia no está en la página actual, guarda los cambios antes
          de buscar en otra página.
        </p>
      )}
      {items.length ? (
        <ul>
          {items.map((item, index) => (
            <li key={`${item.code}-${index}`}>
              <SemanticBadge
                tone={item.severity === "error" ? "error" : "warning"}
                icon={item.severity === "error" ? "close" : "clock"}
                label={item.severity === "error" ? "Error" : "Aviso"}
              />{" "}
              {diagnosticText(item.code)} · {item.count} incidencias
              <p>{diagnosticSuggestion(item.code)}</p>
              <details>
                <summary>Ver referencias afectadas</summary>
                <p>Código: {item.code}</p>
                <p>
                  Las referencias disponibles pueden ser una muestra; el número
                  de incidencias no equivale necesariamente a filas únicas.
                </p>
                <p>
                  Filas:{" "}
                  {item.row_ids.join(", ") || "Sin referencias individuales"}
                </p>
                <p>
                  Campos:{" "}
                  {item.field_ids.join(", ") || "Sin referencias individuales"}
                </p>
              </details>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">Sin diagnósticos en esta revisión.</p>
      )}
    </section>
  );
}
