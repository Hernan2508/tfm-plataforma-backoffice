import { useEffect, useRef, useState, type RefObject } from "react";
import { MasterDialog } from "./MasterDialog";
import { UiIcon } from "../../shared/ui/UiIcon";
export type PendingMasterActions = {
  save: () => Promise<boolean>;
  discard: () => void;
  canSave: boolean;
  canDiscard: boolean;
};
export function MasterPendingDialog({
  actions,
  onStay,
  onContinue,
}: {
  actions: RefObject<PendingMasterActions | undefined>;
  onStay: () => void;
  onContinue: () => void;
}) {
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState("");
  return (
    <MasterDialog
      title="Cambios sin guardar"
      className="master-pending-dialog"
      onClose={() => {
        if (!working) onStay();
      }}
    >
      <p>
        Hay cambios pendientes en esta hoja. Puedes guardarlos antes de
        continuar o permanecer aquí.
      </p>
      {problem && <p role="alert">{problem}</p>}
      <div className="master-toolbar master-pending-actions">
        <button
          disabled={working || !!problem || !actions.current?.canSave}
          onClick={async () => {
            if (!actions.current?.canSave) return;
            setWorking(true);
            try {
              if (await actions.current.save()) {
                if (live.current) onContinue();
              } else
                setProblem(
                  "No se completó el guardado. Los cambios permanecen en la hoja; revisa el resultado antes de continuar.",
                );
            } catch {
              if (live.current)
                setProblem(
                  "No se completó el guardado. Los cambios permanecen en la hoja.",
                );
            } finally {
              if (live.current) setWorking(false);
            }
          }}
        >
          <UiIcon name="check" />
          Guardar y continuar
        </button>
        <button
          className="secondary master-pending-stay"
          disabled={working}
          onClick={onStay}
        >
          <UiIcon name="edit" />
          Continuar editando
        </button>
        <button
          className="secondary master-pending-discard"
          disabled={working || !!problem || !actions.current?.canDiscard}
          onClick={() => {
            if (!actions.current?.canDiscard) return;
            actions.current.discard();
            onContinue();
          }}
        >
          <UiIcon name="close" />
          Descartar y continuar
        </button>
      </div>
    </MasterDialog>
  );
}
export function useMasterPendingTransition(
  dirty: boolean,
  actions: RefObject<PendingMasterActions | undefined>,
  context = "",
) {
  const [pending, setPending] = useState<{
    run: () => void;
    context: string;
  }>();
  return {
    request: (run: () => void) => {
      if (dirty) setPending({ run, context });
      else run();
    },
    dialog:
      pending && pending.context === context ? (
        <MasterPendingDialog
          actions={actions}
          onStay={() => setPending(undefined)}
          onContinue={() => {
            setPending(undefined);
            pending.run();
          }}
        />
      ) : null,
  };
}
