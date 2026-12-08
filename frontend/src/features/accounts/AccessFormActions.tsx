import { UiIcon } from "../../shared/ui/UiIcon";
import { ActionBar } from "../../shared/ui/ActionBar";
export function AccessFormActions({
  label,
  busy,
  onDiscard,
  discardLabel = "Descartar propuesta",
  formId,
  submitDisabled = false,
}: {
  label: string;
  busy: boolean;
  onDiscard?: () => void;
  discardLabel?: string;
  formId?: string;
  submitDisabled?: boolean;
}) {
  return (
    <ActionBar
      className="access-form-actions"
      label="Confirmar o revisar propuesta"
    >
      <button
        type="submit"
        form={formId}
        className="access-primary"
        disabled={busy || submitDisabled}
      >
        <UiIcon name={formId ? "check" : "eye"} />
        {busy ? "Procesando…" : label}
      </button>
      {onDiscard && (
        <button
          type="button"
          className="access-discard"
          disabled={busy}
          onClick={onDiscard}
        >
          <UiIcon name={formId ? "edit" : "close"} />
          {discardLabel}
        </button>
      )}
    </ActionBar>
  );
}
