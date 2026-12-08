import { Form } from "../../shared/ui/forms";
export function ArchiveAccountForm({
  busy,
  onSubmit,
  onCancel,
  onDirty,
}: {
  busy: boolean;
  onSubmit: () => Promise<void>;
  onCancel: () => void;
  onDirty?: (dirty: boolean) => void;
}) {
  return (
    <section
      className="account-archive-confirmation"
      onInputCapture={() => onDirty?.(true)}
    >
      <h3>Eliminar usuario</h3>
      <p>
        Se retirará su acceso y dejará de aparecer en el listado habitual. Se
        conservarán su identidad, relaciones e historial.
      </p>
      <p>
        Las asignaciones de grupo afectadas finalizarán conservando su
        historial.
      </p>
      <p>
        Las sesiones y enlaces vigentes se invalidarán. Restaurar después
        requerirá una nueva invitación y no recuperará los permisos anteriores.
      </p>
      <Form
        submitIcon="trash"
        text="Eliminar usuario"
        reset={false}
        success={false}
        disabled={busy}
        submit={onSubmit}
      >
        <label className="check">
          <input type="checkbox" required />
          Confirmo la retirada de acceso y la conservación del historial.
        </label>
        <button
          type="button"
          className="secondary account-archive-cancel"
          disabled={busy}
          onClick={onCancel}
        >
          Cancelar eliminación
        </button>
      </Form>
    </section>
  );
}
