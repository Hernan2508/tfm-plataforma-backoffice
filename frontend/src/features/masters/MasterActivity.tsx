import { Modal } from "../../shared/ui/Modal";
import { UiIcon } from "../../shared/ui/UiIcon";
import { periodLabel, validDailyPeriod } from "./periods";
import { displayMasterDate, type MasterListEntry } from "./versionEntries";
function date(value: string | null) {
  return value && Number.isFinite(Date.parse(value))
    ? displayMasterDate(value)
    : "No registrado";
}
export function MasterActivity({
  row,
  onClose,
}: {
  row: MasterListEntry;
  onClose: () => void;
}) {
  const version = row.kind === "version";
  const source = row.kind === "source";
  return (
    <Modal
      closeLabel="Cerrar actividad"
      title="Actividad del archivo"
      icon="audit"
      className="master-work-modal master-file-activity-modal"
      onClose={onClose}
      footer={
        <button className="secondary" onClick={onClose}>
          <UiIcon name="close" />
          Cerrar
        </button>
      }
    >
      <dl className="master-file-metadata">
        <div>
          <dt>Archivo</dt>
          <dd>{row.name}</dd>
        </div>
        <div>
          <dt>
            {validDailyPeriod(row.period) ? "Fecha del archivo" : "Periodo"}
          </dt>
          <dd>{periodLabel(row.period)}</dd>
        </div>
        <div>
          <dt>Estado</dt>
          <dd>{row.state}</dd>
        </div>
        <div>
          <dt>Tipo</dt>
          <dd>
            {source
              ? "Fuente original"
              : version
                ? "Versión publicada"
                : "Borrador"}
          </dd>
        </div>
      </dl>
      <section className="master-file-history">
        <h3>
          {source
            ? "Registro en plataforma"
            : version
              ? "Publicación de la versión"
              : "Creación del borrador"}
        </h3>
        <dl className="master-file-metadata">
          <div>
            <dt>
              {source
                ? "Fecha de registro"
                : version
                  ? "Fecha de publicación"
                  : "Fecha de creación"}
            </dt>
            <dd>{date(row.date)}</dd>
          </div>
          <div>
            <dt>{row.authorLabel}</dt>
            <dd>{row.author ?? "No registrado"}</dd>
          </div>
        </dl>
      </section>
      {!version && !source && (
        <section className="master-file-history">
          <h3>Última modificación</h3>
          <dl className="master-file-metadata">
            <div>
              <dt>Fecha de modificación</dt>
              <dd>{date(row.changedAt)}</dd>
            </div>
            <div>
              <dt>Modificado por</dt>
              <dd>{row.changedBy ?? "No registrado"}</dd>
            </div>
          </dl>
        </section>
      )}
      <p className="master-file-preservation">
        <UiIcon name={source ? "file" : version ? "shield" : "edit"} />
        <span>
          {source
            ? "Original conservado"
            : version
              ? "Versión publicada de solo lectura"
              : "Borrador en preparación"}{" "}
          · Fechas en hora de Lima.
        </span>
      </p>
    </Modal>
  );
}
