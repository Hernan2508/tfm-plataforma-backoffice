import { UiIcon } from "../../shared/ui/UiIcon";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { Modal } from "../../shared/ui/Modal";
import { Form, Select } from "../../shared/ui/forms";
import { LoadState, Pagination } from "../../shared/ui/feedback";
import { useLoad } from "../../shared/hooks/useLoad";
import type { operations } from "../../contract";
import type { PeriodTree } from "./model";
import { mastersApi } from "./api";
import { documentPeriodLabel, validDailyPeriod } from "./periods";
import "./comparison.css";
type Query = operations["compareMasterDocuments"]["parameters"]["query"];
type Choice = {
  id: string;
  type: "draft" | "version";
  period: string;
  revision?: number;
  label: string;
};
function choicesOf(periods: PeriodTree): Choice[] {
  return periods.results.flatMap((year) =>
    year.periods.flatMap((period) => [
      ...period.versions.map((item): Choice => ({
        id: item.id,
        type: "version",
        period: item.period,
        label: `${documentPeriodLabel(item.period)} · Versión ${item.version_number}`,
      })),
      ...period.drafts
        .filter(
          (item) =>
            item.status === "draft" &&
            item.validated_revision === item.revision &&
            item.validation_summary.is_valid &&
            item.validation_summary.row_count > 0,
        )
        .map((item): Choice => ({
          id: item.id,
          type: "draft",
          period: item.period,
          revision: item.revision,
          label: `${documentPeriodLabel(item.period)} · Borrador validado · revisión ${item.revision}`,
        })),
    ]),
  );
}
export function MasterComparison({
  masterId,
  periods,
  context,
  onReload,
}: {
  masterId: string;
  periods: PeriodTree;
  context: string;
  onReload: () => void;
}) {
  const location = useLocation();
  const requested = location.hash === "#comparar-documentos";
  const [open, setOpen] = useState(requested);
  const entry = useRef<HTMLDivElement>(null);
  const choices = choicesOf(periods);
  useEffect(() => {
    if (requested) entry.current?.focus();
  }, [requested]);
  if (choices.length < 2 && !requested) return null;
  return (
    <div
      className="master-comparison-entry"
      id="comparar-documentos"
      ref={entry}
      tabIndex={-1}
    >
      <button
        className="secondary"
        disabled={choices.length < 2}
        onClick={() => setOpen(true)}
      >
        <UiIcon name="audit" />
        Comparar versiones
      </button>
      <p className="muted">
        Elige dos publicaciones o borradores con validación vigente para
        comparar sus cambios. Las fuentes originales no se comparan.
      </p>
      {choices.length < 2 && (
        <p>
          No hay dos documentos elegibles. La comparación estará disponible
          cuando exista otra publicación o un borrador validado con datos.
        </p>
      )}
      {open && choices.length >= 2 && (
        <ComparisonDialog
          key={context}
          masterId={masterId}
          choices={choices}
          context={context}
          onReload={onReload}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}
function ComparisonDialog({
  masterId,
  choices,
  context,
  onReload,
  onClose,
}: {
  masterId: string;
  choices: Choice[];
  context: string;
  onReload: () => void;
  onClose: () => void;
}) {
  const [before, setBefore] = useState("");
  const [after, setAfter] = useState("");
  const [query, setQuery] = useState<Query>();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [change, setChange] = useState<NonNullable<Query["change"]>>("all");
  const loaded = useLoad(
    JSON.stringify([
      "master-comparison",
      context,
      masterId,
      query,
      page,
      pageSize,
      change,
    ]),
    (signal) =>
      query
        ? mastersApi.comparison(
            masterId,
            { ...query, page, page_size: pageSize, change },
            signal,
          )
        : Promise.resolve(undefined),
  );
  const value = loaded.data;
  const path = (type: "version" | "draft", id: string) =>
    `/masters/${masterId}/${type === "version" ? "versions" : "drafts"}/${id}/view`;
  const text = (item: string | null) =>
    item === null
      ? "Sin valor (null)"
      : item === ""
        ? "Vacío (cadena vacía)"
        : item;
  return (
    <Modal
      title="Comparar versiones"
      icon="audit"
      closeLabel="Cerrar comparación"
      className="master-comparison-modal master-work-modal"
      onClose={onClose}
      footer={
        <button className="secondary" onClick={onClose}>
          <UiIcon name="close" />
          Cerrar
        </button>
      }
    >
      <p>
        Comparación completa calculada en el servidor, paginada por diferencias.
        Solo admite publicaciones y borradores con validación vigente y
        estructura compatible; fuentes originales y previsualizaciones quedan
        fuera.
      </p>
      {choices.length < 2 ? (
        <p>
          No hay dos documentos elegibles. Valida borradores con datos para
          disponer de dos documentos compatibles. También puedes elegir
          versiones publicadas.
        </p>
      ) : (
        <Form
          text="Comparar documentos"
          submitIcon="audit"
          disabled={loaded.busy}
          reset={false}
          success={false}
          submit={async () => {
            const a = choices.find(
              (item) => `${item.type}:${item.id}` === before,
            );
            const b = choices.find(
              (item) => `${item.type}:${item.id}` === after,
            );
            if (!a || !b || before === after)
              throw new Error("Elige dos documentos distintos.");
            setPage(1);
            setQuery({
              before_type: a.type,
              before_id: a.id,
              ...(a.revision !== undefined
                ? { before_revision: a.revision }
                : {}),
              after_type: b.type,
              after_id: b.id,
              ...(b.revision !== undefined
                ? { after_revision: b.revision }
                : {}),
            });
            loaded.reload();
          }}
        >
          <Select
            name="before"
            label="Antes"
            value={before}
            onChange={(value) => {
              setBefore(value);
              setQuery(undefined);
            }}
          >
            <option value="">Elige el documento anterior</option>
            {choices.map((item) => (
              <option
                key={`${item.type}:${item.id}`}
                value={`${item.type}:${item.id}`}
              >
                {item.label}
              </option>
            ))}
          </Select>
          <Select
            name="after"
            label="Después"
            value={after}
            onChange={(value) => {
              setAfter(value);
              setQuery(undefined);
            }}
          >
            <option value="">Elige el documento posterior</option>
            {choices.map((item) => (
              <option
                key={`${item.type}:${item.id}`}
                value={`${item.type}:${item.id}`}
              >
                {item.label}
              </option>
            ))}
          </Select>
        </Form>
      )}
      {query && (
        <div className="master-comparison-filters">
          <Select
            name="change"
            label="Tipo de diferencia"
            value={change}
            onChange={(value) => {
              setChange(value as NonNullable<Query["change"]>);
              setPage(1);
            }}
          >
            <option value="all">Todas las diferencias</option>
            <option value="added">Filas agregadas</option>
            <option value="modified">Filas modificadas</option>
            <option value="removed">Filas retiradas</option>
          </Select>
          <Select
            name="page-size"
            label="Filas por página de comparación"
            value={String(pageSize)}
            onChange={(value) => {
              setPageSize(Number(value));
              setPage(1);
            }}
          >
            {[1, 5, 10, 25].map((size) => (
              <option key={size} value={String(size)}>
                {size}
              </option>
            ))}
          </Select>
        </div>
      )}
      <LoadState {...loaded} />
      {loaded.status === 409 && (
        <div role="alert">
          <p>
            La revisión o estructura cambió. Actualiza los documentos antes de
            comparar de nuevo.
          </p>
          <button
            className="secondary"
            onClick={() => {
              setQuery(undefined);
              onReload();
            }}
          >
            Actualizar documentos
          </button>
        </div>
      )}
      {loaded.status === 413 && query && (
        <div role="alert">
          <p>
            La respuesta supera el límite. Reduce las filas por página; si una
            sola fila resulta excesiva, abre las lecturas. No se han truncado
            valores.
          </p>
          <Link to={path(query.before_type, query.before_id)}>
            Abrir lectura anterior
          </Link>
          <Link to={path(query.after_type, query.after_id)}>
            Abrir lectura posterior
          </Link>
        </div>
      )}
      {loaded.error && loaded.status !== 409 && loaded.status !== 413 && (
        <button className="secondary" onClick={loaded.reload}>
          Reintentar comparación
        </button>
      )}
      {value && (
        <>
          <div className="master-comparison-documents">
            <p>
              Antes: {documentPeriodLabel(value.before.period)} ·{" "}
              {value.before.type === "version"
                ? "Publicación"
                : `Borrador revisión ${value.before.revision}`}
            </p>
            <p>
              Después: {documentPeriodLabel(value.after.period)} ·{" "}
              {value.after.type === "version"
                ? "Publicación"
                : `Borrador revisión ${value.after.revision}`}
            </p>
          </div>
          <dl className="master-comparison-summary">
            {(
              [
                ["Agregadas", value.summary.added],
                ["Modificadas", value.summary.modified],
                ["Retiradas", value.summary.removed],
                ["Sin cambios", value.summary.unchanged],
              ] as const
            ).map(([label, count]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{count}</dd>
              </div>
            ))}
          </dl>
          <p>
            Resumen global anterior al filtro y a la paginación. Campos
            excluidos:{" "}
            {value.ignored_field_ids
              .map(
                (id) =>
                  value.fields.find((field) => field.id === id)?.label ?? id,
              )
              .join(", ") || "ninguno"}
            . {validDailyPeriod(value.after.period) ? "Fecha" : "Periodo"} es
            metadato y se declara explícitamente cuando está excluido.
          </p>
          <div className="master-comparison-table">
            <table>
              <thead>
                <tr>
                  <th>Clave / cambio</th>
                  <th>Campo</th>
                  <th>Antes</th>
                  <th>Después</th>
                </tr>
              </thead>
              <tbody>
                {value.results.flatMap((row, index) =>
                  row.changes.map((cell) => (
                    <tr
                      className={`master-comparison-${row.change}`}
                      key={`${row.key_hash}:${cell.field_id}`}
                    >
                      <td>
                        <UiIcon
                          name={
                            row.change === "added"
                              ? "check"
                              : row.change === "removed"
                                ? "trash"
                                : "edit"
                          }
                        />
                        Diferencia {(page - 1) * pageSize + index + 1} ·{" "}
                        {
                          {
                            added: "Agregada",
                            modified: "Modificada",
                            removed: "Retirada",
                          }[row.change]
                        }
                        <dl className="master-comparison-key">
                          {value.fields
                            .filter((field) => field.is_key)
                            .map((field) => (
                              <div key={field.id}>
                                <dt>{field.label}</dt>
                                <dd>
                                  {Object.hasOwn(row.key_values, field.id)
                                    ? text(row.key_values[field.id])
                                    : "Clave no disponible"}
                                </dd>
                              </div>
                            ))}
                        </dl>
                      </td>
                      <td>
                        {value.fields.find(
                          (field) => field.id === cell.field_id,
                        )?.label ?? "Campo"}
                      </td>
                      <td>{text(cell.before)}</td>
                      <td>{text(cell.after)}</td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
          {!value.count && (
            <p>
              No hay diferencias del tipo seleccionado. El resumen global se
              mantiene.
            </p>
          )}
          <Pagination
            page={page}
            data={value}
            setPage={setPage}
            updating={loaded.busy}
          />
        </>
      )}
    </Modal>
  );
}
