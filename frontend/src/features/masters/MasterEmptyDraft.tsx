import { useState } from "react";
import { Link } from "react-router";
import { useLoad } from "../../shared/hooks/useLoad";
import { Form, Select } from "../../shared/ui/forms";
import { LoadState } from "../../shared/ui/feedback";
import { UiIcon } from "../../shared/ui/UiIcon";
import { mastersApi } from "./api";
import {
  hasOperation,
  type Draft,
  type MasterDetail,
  type ImportPreview,
} from "./model";
import { createDraftImport } from "./draftImport";
export function MasterEmptyDraft({
  master,
  draft,
  context,
  disabled,
  onPreview,
}: {
  master: MasterDetail;
  draft: Draft;
  context: string;
  disabled: boolean;
  onPreview: (
    work: (signal?: AbortSignal) => Promise<ImportPreview>,
  ) => Promise<void>;
}) {
  const daily = master.period_granularity === "day";
  const canPrepareSource =
    hasOperation(master, "edit") &&
    hasOperation(master, "import") &&
    hasOperation(master, "read");
  const sources = useLoad(
    JSON.stringify([
      "empty-draft-sources",
      context,
      draft.id,
      draft.schema_id,
      canPrepareSource,
    ]),
    (signal) =>
      canPrepareSource
        ? mastersApi.sources(master.id, signal)
        : Promise.resolve({ results: [] }),
  );
  const [selected, setSelected] = useState("");
  const inPeriod =
    sources.data?.results
      .flatMap((year) => year.periods)
      .filter((entry) => entry.period === draft.period)
      .flatMap((entry) => entry.sources) ?? [];
  const compatible = inPeriod.filter(
    (source) => source.schema_id === draft.schema_id,
  );
  const unconfirmed = inPeriod.filter(
    (source) => source.schema_id !== draft.schema_id,
  );
  const chosen =
    compatible.find((source) => source.id === selected) ?? compatible[0];
  return (
    <section
      className="card master-empty-draft"
      aria-labelledby="empty-draft-title"
    >
      <h2 id="empty-draft-title">Borrador sin datos</h2>
      <p>
        Este borrador todavía no contiene registros. Puedes cargar un archivo o
        agregar una fila al final de la tabla según tus permisos. El borrador
        actual y el historial se conservan.
      </p>
      {canPrepareSource && (
        <>
          <LoadState {...sources} />
          {sources.error && (
            <button
              className="secondary"
              disabled={disabled}
              onClick={sources.reload}
            >
              {daily
                ? "Reintentar fuentes de la fecha"
                : "Reintentar fuentes del periodo"}
            </button>
          )}
          {compatible.length > 0 && (
            <Form
              text="Preparar edición de fuente en este borrador"
              submitIcon="edit"
              disabled={disabled || sources.busy || !!sources.error}
              reset={false}
              success={false}
              submit={async () => {
                if (!chosen)
                  throw new Error("Selecciona una fuente compatible.");
                await onPreview((signal) =>
                  createDraftImport(
                    master.id,
                    draft,
                    { source: chosen },
                    undefined,
                    signal,
                  ),
                );
              }}
            >
              <Select
                name="source_id"
                label={
                  daily
                    ? "Fuente registrada para esta fecha"
                    : "Fuente registrada para este periodo"
                }
                value={chosen?.id ?? ""}
                onChange={setSelected}
              >
                {compatible.map((source) => (
                  <option value={source.id} key={source.id}>
                    {source.name} · {source.row_count} filas
                  </option>
                ))}
              </Select>
              <p className="muted">
                Se abrirá una previsualización editable sobre este mismo
                borrador. Confirmar la incorporación de las filas será un paso
                separado.
              </p>
            </Form>
          )}
          {!sources.busy && !sources.error && !inPeriod.length && (
            <p>
              No hay fuentes registradas para{" "}
              {daily ? "esta fecha" : "este periodo"}.
            </p>
          )}
          {!sources.busy && !sources.error && unconfirmed.length > 0 && (
            <p>
              No se ha confirmado la compatibilidad de la estructura de{" "}
              {unconfirmed.length === 1
                ? "una fuente"
                : `${unconfirmed.length} fuentes`}{" "}
              de {daily ? "esta fecha" : "este periodo"}. Para usarla, vuelve al
              listado y elige «Editar» sobre la fuente: se preparará una copia
              con su estructura original.
            </p>
          )}
        </>
      )}
      <div className="master-toolbar">
        {hasOperation(master, "import") && (
          <Link className="master-action master-action-import" to="#importar">
            <UiIcon name="flow" />
            Subir archivo a este borrador
          </Link>
        )}
        <Link
          className="master-action master-action-view"
          to={`/masters/${master.id}`}
        >
          <UiIcon name="catalog" />
          Volver a fuentes y versiones
        </Link>
      </div>
    </section>
  );
}
