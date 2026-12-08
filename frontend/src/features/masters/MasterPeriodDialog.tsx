import { useId } from "react";
import { Link } from "react-router";
import { Modal } from "../../shared/ui/Modal";
import { Field, Form } from "../../shared/ui/forms";
import { Notice } from "../../shared/ui/feedback";
import { UiIcon } from "../../shared/ui/UiIcon";
import type { MasterDetail } from "./model";
import { currentLimaPeriod, periodLabel, validDailyPeriod } from "./periods";
import { useDraftPreparation } from "./useDraftPreparation";
import { MasterCsvDialog } from "./MasterCsvDialog";
import type { CsvSourceRegistration } from "./useCsvSourceRegistration";
import "./MasterPeriodDialog.css";

type BaseProps = {
  master: MasterDetail;
  context: string;
  onClose: () => void;
};
type ManualProps = BaseProps & { mode: "manual"; onCreated: () => void };
type Props =
  | ManualProps
  | (BaseProps & {
      mode: "csv";
      onRegistered: (result: CsvSourceRegistration) => void;
    });

export function MasterPeriodDialog(props: Props) {
  return props.mode === "csv" ? (
    <MasterCsvDialog key={props.context} {...props} />
  ) : (
    <ManualPeriodDialog {...props} />
  );
}

function ManualPeriodDialog({
  master,
  context,
  onClose,
  onCreated,
}: ManualProps) {
  const formId = useId();
  const daily = master.period_granularity === "day";
  const preparation = useDraftPreparation(master, context, onCreated);
  const recovery = preparation.prepared;
  return (
    <Modal
      className="master-period-dialog"
      title="Crear manualmente"
      icon="edit"
      busy={preparation.busy}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="secondary"
            onClick={onClose}
            disabled={preparation.busy}
          >
            <UiIcon name="close" />
            Cancelar
          </button>
          {!recovery && (
            <button
              type="submit"
              form={formId}
              className="master-primary-action"
              disabled={preparation.busy}
            >
              <UiIcon name="edit" />
              Crear borrador vacío
            </button>
          )}
        </>
      }
    >
      {recovery ? (
        <>
          <Notice message={preparation.error} error />
          <p>
            El borrador de <strong>{periodLabel(recovery.draft.period)}</strong>{" "}
            ya está guardado.
          </p>
          <Link to={`/masters/${master.id}/drafts/${recovery.draft.id}`}>
            Abrir el borrador creado
          </Link>
        </>
      ) : (
        <>
          <p>
            Elige {daily ? "la fecha" : "el periodo"}. Se abrirá un borrador
            vacío para que agregues las filas en el editor.
          </p>
          <Form
            id={formId}
            submitButton={false}
            success={false}
            reset={false}
            disabled={preparation.busy}
            submit={async ({ period }) => {
              if (daily && !validDailyPeriod(period))
                throw new Error("Selecciona una fecha válida.");
              return preparation.create(period);
            }}
          >
            <Field
              name="period"
              label={daily ? "Fecha del borrador" : "Periodo del borrador"}
              type={daily ? "date" : "month"}
              defaultValue={currentLimaPeriod(master.period_granularity)}
            />
          </Form>
        </>
      )}
    </Modal>
  );
}
