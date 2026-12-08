import { useEffect, useId, useRef, useState } from "react";
import { Modal } from "../../shared/ui/Modal";
import { Field, Form } from "../../shared/ui/forms";
import { UiIcon } from "../../shared/ui/UiIcon";
import { mastersApi } from "./api";
import { saveWorkbook } from "./download";
import { validateMasterFile } from "./draftImport";
import type { MasterDetail } from "./model";
import { currentLimaPeriod, validDailyPeriod } from "./periods";
import {
  useCsvSourceRegistration,
  type CsvSourceRegistration,
} from "./useCsvSourceRegistration";
import { useMasterAction } from "./useMasterAction";
import { MasterCsvReview } from "./MasterCsvReview";

function CsvError({
  message,
  title,
  id,
}: {
  message: string;
  title: string;
  id?: string;
}) {
  if (!message) return null;
  return (
    <div id={id} className="master-csv-error" role="alert">
      <span className="master-csv-error-icon">
        <UiIcon name="close" />
      </span>
      <div>
        <strong>{title}</strong>
        <p>{message}</p>
      </div>
    </div>
  );
}

export function MasterCsvDialog({
  master,
  context,
  onClose,
  onRegistered,
}: {
  master: MasterDetail;
  context: string;
  onClose: () => void;
  onRegistered: (result: CsvSourceRegistration) => void;
}) {
  const formId = useId();
  const [file, setFile] = useState<File>();
  const [fileError, setFileError] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const daily = master.period_granularity === "day";
  const [period, setPeriod] = useState(() =>
    currentLimaPeriod(master.period_granularity),
  );
  const hasSelectedPeriod = daily
    ? validDailyPeriod(period)
    : /^[0-9]{4}-[0-9]{2}$/.test(period);
  const feedback = useRef<HTMLDivElement>(null);
  const [feedbackVersion, setFeedbackVersion] = useState(0);
  const registration = useCsvSourceRegistration(master, context, onRegistered);
  const template = useMasterAction(context);
  const busy = registration.busy || template.busy;
  const { result, recovery, progress } = registration;
  const reviewRequired = result?.status === "review_required";
  const progressLabel =
    progress?.phase === "upload"
      ? "Subiendo archivo…"
      : progress?.phase === "preparing"
        ? "Preparando carga…"
        : "Validando y registrando la fuente…";
  useEffect(() => {
    if (!feedbackVersion) return;
    // Form restores its own feedback focus when submit settles.
    // Reveal this modal's result once that work and its layout have completed.
    const frame = requestAnimationFrame(() => {
      feedback.current?.focus({ preventScroll: true });
      feedback.current?.scrollIntoView?.({
        block: "start",
        behavior: "instant",
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [feedbackVersion]);
  const showFeedback = () => setFeedbackVersion((value) => value + 1);
  return (
    <Modal
      className="master-period-dialog master-period-dialog--csv"
      title="Importar CSV"
      icon="upload"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="secondary"
            onClick={onClose}
            disabled={busy}
          >
            <UiIcon name="close" />
            {result || recovery ? "Cerrar" : "Cancelar"}
          </button>
          {registration.busy && (
            <p className="master-csv-progress" role="status">
              {progressLabel}
            </p>
          )}
          {recovery !== "blocked" && (
            <button
              type={recovery ? "button" : "submit"}
              form={recovery ? undefined : formId}
              className="master-period-import-action"
              disabled={
                busy ||
                !file ||
                (daily && !hasSelectedPeriod) ||
                (!recovery && reviewRequired && !acknowledged)
              }
              aria-busy={registration.busy || undefined}
              onClick={
                recovery
                  ? async () => {
                      await registration.retry()?.catch(() => {});
                      showFeedback();
                    }
                  : undefined
              }
            >
              {registration.busy ? (
                <span className="master-csv-spinner" aria-hidden="true" />
              ) : (
                <UiIcon
                  name={reviewRequired && !recovery ? "check" : "upload"}
                />
              )}
              {recovery
                ? "Reintentar registro"
                : reviewRequired
                  ? "Registrar fuente"
                  : "Subir archivo"}
            </button>
          )}
        </>
      }
    >
      <p className="master-csv-intro">
        Elige {daily ? "la fecha" : "el periodo"} y sube el CSV. Si supera la
        validación, se añadirá a la lista de versiones como fuente registrada.
      </p>
      <div className="master-csv-layout">
        <Form
          id={formId}
          className="master-csv-upload-panel"
          submitButton={false}
          success={false}
          reset={false}
          disabled={busy || !!recovery}
          submit={async () => {
            if (
              !file ||
              (daily && !hasSelectedPeriod) ||
              (reviewRequired && !acknowledged)
            )
              return;
            await registration
              .upload(period, file, reviewRequired)
              ?.catch(() => {});
            showFeedback();
          }}
        >
          <div className="master-csv-section-heading">
            <span className="master-csv-section-icon">
              <UiIcon name="upload" />
            </span>
            <div>
              <h3>{daily ? "Archivo y fecha" : "Archivo y periodo"}</h3>
            </div>
          </div>
          <div className="master-period-fields">
            <Field
              name="period"
              label={daily ? "Fecha del archivo" : "Periodo del archivo"}
              type={daily ? "date" : "month"}
              value={period}
              onChange={(value) => {
                setPeriod(value);
                setAcknowledged(false);
                registration.changeSelection();
              }}
            />
            <div className="field">
              <label htmlFor={`${formId}-file`}>Archivo CSV</label>
              <div className="master-csv-file-control">
                <input
                  id={`${formId}-file`}
                  type="file"
                  accept=".csv"
                  required
                  disabled={busy || !!recovery}
                  aria-invalid={!!fileError}
                  aria-describedby={`${formId}-file-hint${fileError ? ` ${formId}-file-error` : ""}`}
                  onChange={(event) => {
                    const chosen = event.currentTarget.files?.[0];
                    const invalid =
                      chosen &&
                      (!/\.csv$/i.test(chosen.name) ||
                        validateMasterFile(chosen));
                    setFileError(
                      invalid
                        ? "Selecciona un CSV no vacío de hasta 16 MiB."
                        : "",
                    );
                    setFile(invalid ? undefined : chosen);
                    setAcknowledged(false);
                    registration.changeSelection();
                    if (invalid) event.currentTarget.value = "";
                  }}
                />
                <span className="master-csv-file-picker" aria-hidden="true">
                  <UiIcon name="file" /> Seleccionar archivo
                </span>
                <span className="master-csv-file-name" aria-hidden="true">
                  {file?.name ?? "Ningún archivo seleccionado"}
                </span>
              </div>
              <small id={`${formId}-file-hint`}>
                Solo .csv, hasta 16 MiB. La plantilla debe contener filas de
                datos.
              </small>
              <CsvError
                id={`${formId}-file-error`}
                message={fileError}
                title="Archivo no compatible"
              />
            </div>
          </div>
        </Form>
        <section className="master-period-template" aria-label="Plantilla CSV">
          <div className="master-period-template-copy">
            <span className="master-csv-section-icon">
              <UiIcon name="file" />
            </span>
            <h3>Plantilla y formato</h3>
            <p>Completa tus registros con la plantilla de esta maestra.</p>
          </div>
          <ol className="master-csv-requirements" role="list">
            <li>
              <span className="master-csv-step" aria-hidden="true">
                01
              </span>
              <strong>Encabezados</strong>
              <span>Conserva los nombres de las columnas de la plantilla.</span>
            </li>
            <li>
              <span className="master-csv-step" aria-hidden="true">
                02
              </span>
              <strong>Formato CSV</strong>
              <span>Guarda el archivo en UTF-8, separado por comas.</span>
            </li>
            <li>
              <span className="master-csv-step" aria-hidden="true">
                03
              </span>
              <strong>{daily ? "Fecha" : "Periodo"}</strong>
              <span>
                Usa <strong>{daily ? "AAAAMMDD" : "AAAAMM"}</strong> en la
                columna {daily ? "Fecha" : "Periodo"}.
                {hasSelectedPeriod && (
                  <>
                    {" "}
                    {daily
                      ? "Para el día elegido, escribe"
                      : "Para el mes elegido, escribe"}{" "}
                    <strong>{period.replaceAll("-", "")}</strong>.
                  </>
                )}
              </span>
            </li>
          </ol>
          {master.kind === "matriz_unica" && (
            <div className="master-csv-key-requirement">
              <h4>
                <UiIcon name="matrix" /> Campos clave obligatorios
              </h4>
              <ul role="list">
                {[
                  "Quiebre",
                  "Motivo",
                  "SubMotivo",
                  "SubNivel",
                  "Estado_Tematico",
                ].map((field) => (
                  <li key={field}>{field}</li>
                ))}
              </ul>
              <p>
                La combinación de los cinco campos debe ser única en el archivo.
                Las demás columnas de datos pueden quedar vacías.
              </p>
            </div>
          )}
          {master.kind === "backs_agrupados" && (
            <div className="master-csv-key-requirement">
              <h4>
                <UiIcon name="matrix" /> Campos obligatorios
              </h4>
              <ul role="list">
                {["Periodo", "Back_Office_BA", "Item"].map((field) => (
                  <li key={field}>{field}</li>
                ))}
              </ul>
              <p>
                Back_Office_BA debe ser único en el archivo. Los espacios al
                inicio o al final no hacen que un valor sea distinto. Las demás
                columnas de datos pueden quedar vacías.
              </p>
            </div>
          )}
          {daily && (
            <div className="master-csv-key-requirement">
              <h4>
                <UiIcon name="user" /> DNI como texto
              </h4>
              <p>
                Conserva los ceros iniciales del DNI tal como figuran en el
                archivo de origen.
              </p>
            </div>
          )}
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() =>
              void template
                .run(async (ensureCurrent) => {
                  const blob = await mastersApi.downloadCsvTemplate(
                    master.id,
                    template.signal,
                  );
                  ensureCurrent();
                  saveWorkbook(
                    blob,
                    daily
                      ? "plantilla-maestra-personal.csv"
                      : "plantilla-maestra.csv",
                  );
                })
                .catch(() => {})
            }
          >
            <UiIcon name="download" />
            {template.busy
              ? "Preparando plantilla…"
              : "Descargar plantilla CSV"}
          </button>
          <CsvError
            message={template.error}
            title="No se descargó la plantilla"
          />
        </section>
      </div>
      <div ref={feedback} tabIndex={-1} className="master-period-feedback">
        <CsvError
          message={registration.error}
          title="No se pudo registrar la fuente"
        />
        {recovery === "retry" && (
          <div className="master-csv-information" role="status">
            <span className="master-csv-information-icon">
              <UiIcon name="clock" />
            </span>
            <div>
              <h4>Registro pendiente de confirmar</h4>
              <p>
                No recibimos la confirmación. Puedes reintentar la misma
                solicitud. Si el archivo ya se registró, recuperaremos ese
                resultado sin duplicarlo.
              </p>
            </div>
          </div>
        )}
        {result && <MasterCsvReview result={result} daily={daily} />}
      </div>
      {reviewRequired && !recovery && (
        <label className="check">
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(event) => setAcknowledged(event.target.checked)}
            disabled={busy}
          />
          He revisado los avisos y quiero registrar el archivo.
        </label>
      )}
      <p className="master-period-note">
        <UiIcon name="shield" />
        El archivo queda disponible para consulta por{" "}
        {daily ? "fecha" : "periodo"}. Para modificarlo, puedes preparar un
        borrador desde la lista de versiones.
      </p>
    </Modal>
  );
}
