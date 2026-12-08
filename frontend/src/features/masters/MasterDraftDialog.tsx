import { useRef, useState } from "react";
import { Link } from "react-router";
import { Modal } from "../../shared/ui/Modal";
import { Form, Field, Select } from "../../shared/ui/forms";
import { hasOperation, type MasterDetail, type Source } from "./model";
import { currentLimaPeriod, periodLabel, validDailyPeriod } from "./periods";
import { Notice } from "../../shared/ui/feedback";
import { UiIcon } from "../../shared/ui/UiIcon";
import { validateMasterFile, type DraftImportInput } from "./draftImport";
import { useDraftPreparation } from "./useDraftPreparation";
import { TransferStatus } from "../../shared/ui/TransferStatus";
export function MasterDraftDialog({
  master,
  context,
  source,
  baseVersion,
  sources = [],
  onClose,
  onCreated,
}: {
  master: MasterDetail;
  context: string;
  source?: Source;
  baseVersion?: { id: string; period: string };
  sources?: Source[];
  onClose: () => void;
  onCreated: () => void;
}) {
  const daily = master.period_granularity === "day";
  const [period, setPeriod] = useState(
    () => source?.period ?? currentLimaPeriod(master.period_granularity),
  );
  const [origin, setOrigin] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const preparation = useDraftPreparation(master, context, onCreated);
  const canImport =
    hasOperation(master, "edit") && hasOperation(master, "import");
  const available = sources.filter((item) => item.period === period);
  return (
    <Modal
      title={
        source
          ? "Editar fuente registrada"
          : baseVersion
            ? "Nueva revisión de versión publicada"
            : "Nueva versión para periodo"
      }
      icon="edit"
      closeLabel="Cerrar preparación de borrador"
      onClose={onClose}
      busy={preparation.busy}
      className="master-work-modal"
      footer={
        <button
          className="secondary"
          disabled={preparation.busy}
          onClick={onClose}
        >
          <UiIcon name="close" />
          Cerrar
        </button>
      }
    >
      <TransferStatus progress={preparation.progress} />
      <p>
        Se preparará una copia editable. La fuente original y las versiones
        publicadas se conservan. Revisar las filas no confirma la importación ni
        publica los datos.
      </p>
      {source && (
        <p>
          Fuente seleccionada: <strong>{source.name}</strong> ·{" "}
          {periodLabel(source.period)}. Abrirás sus filas en una
          previsualización editable.
        </p>
      )}
      {baseVersion && (
        <p>
          Versión base: {periodLabel(baseVersion.period)}. Selecciona{" "}
          {daily ? "la fecha" : "el periodo"} del nuevo borrador.
        </p>
      )}
      {!preparation.prepared && (
        <Form
          text={
            source
              ? "Preparar edición de fuente"
              : baseVersion
                ? "Crear borrador"
                : origin === "empty"
                  ? "Crear borrador vacío"
                  : "Preparar datos del borrador"
          }
          submitIcon="edit"
          reset={false}
          success={false}
          disabled={
            preparation.busy ||
            !hasOperation(master, "edit") ||
            (!!source && !canImport)
          }
          submit={async (values) => {
            if (daily && !validDailyPeriod(values.period))
              throw new Error("Selecciona una fecha válida.");
            let input: DraftImportInput | undefined;
            if (source) input = { source };
            else if (!baseVersion && origin !== "empty") {
              if (!canImport)
                throw new Error("No tienes permiso para importar datos.");
              if (origin === "upload") {
                const selected = file.current?.files?.[0];
                if (!selected)
                  throw new Error("Selecciona un archivo CSV o XLSX.");
                const error = validateMasterFile(selected);
                if (error) throw new Error(error);
                input = { file: selected };
              } else {
                const selected = available.find((item) => item.id === origin);
                if (!selected)
                  throw new Error(
                    "Selecciona cómo cargar los datos del borrador.",
                  );
                input = { source: selected };
              }
            }
            await preparation.create(values.period, input, baseVersion?.id);
          }}
        >
          {source ? (
            <input type="hidden" name="period" value={source.period} />
          ) : (
            <Field
              name="period"
              label={daily ? "Fecha del borrador" : "Periodo del borrador"}
              type={daily ? "date" : "month"}
              value={period}
              onChange={(value) => {
                setPeriod(value);
                setOrigin("");
              }}
            />
          )}
          {!source && !baseVersion && (
            <>
              <Select
                name="origin"
                label="Cómo cargar los datos"
                value={origin}
                onChange={setOrigin}
              >
                <option value="">Selecciona una opción</option>
                {canImport &&
                  available.map((item) => (
                    <option key={item.id} value={item.id}>
                      Fuente registrada: {item.name} · {item.row_count} filas
                    </option>
                  ))}
                {canImport && (
                  <option value="upload">Subir un archivo CSV o XLSX</option>
                )}
                <option value="empty">
                  Crear un borrador vacío, sin datos
                </option>
              </Select>
              <p className="muted">
                {available.length
                  ? `${available.length} fuentes registradas para este periodo.`
                  : "No hay fuentes registradas para este periodo."}{" "}
                La importación se revisa antes de confirmarla.
              </p>
              {!canImport && (
                <p className="muted">
                  Tus permisos actuales permiten preparar un borrador vacío; la
                  carga de datos requiere permiso de importación.
                </p>
              )}
              {origin === "upload" && (
                <label className="field">
                  Archivo CSV o XLSX
                  <input type="file" ref={file} accept=".csv,.xlsx" required />
                </label>
              )}
              {origin === "empty" && (
                <label className="check">
                  <input type="checkbox" required />
                  Confirmo crear un borrador sin datos.
                </label>
              )}
            </>
          )}
          {baseVersion && (
            <label className="check">
              <input type="checkbox" required />
              Confirmo crear una revisión independiente, conservando la versión
              publicada.
            </label>
          )}
        </Form>
      )}
      {preparation.prepared && (
        <section role="status">
          <Notice message={preparation.error} error />
          <h3>
            {preparation.prepared.input
              ? "Borrador creado; datos pendientes de previsualizar"
              : "Borrador creado"}
          </h3>
          <p>
            El borrador {preparation.prepared.draft.period} ya está guardado. No
            vuelvas a crearlo.
          </p>
          {preparation.prepared.input && (
            <Form
              text="Reintentar previsualización"
              submitIcon="eye"
              success={false}
              reset={false}
              disabled={preparation.busy}
              submit={async () => preparation.retry()}
            >
              <p>
                Reintenta únicamente la lectura de los datos para preparar la
                revisión.
              </p>
            </Form>
          )}
          <Link
            to={`/masters/${master.id}/drafts/${preparation.prepared.draft.id}`}
          >
            Abrir el borrador creado
          </Link>
        </section>
      )}
    </Modal>
  );
}
