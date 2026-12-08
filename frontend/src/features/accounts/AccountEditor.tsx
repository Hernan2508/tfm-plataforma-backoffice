import { useState } from "react";
import { ApiError, type User } from "../../shared/api/accessClient";
import { validatePersonNames } from "../../shared/access/personNames";
import { Form, Field } from "../../shared/ui/forms";
import { accountsApi } from "./api";
export function AccountEditor({
  user,
  onDirty,
  onBusy,
  onSaved,
  onDenied,
}: {
  user: User;
  onDirty: (dirty: boolean) => void;
  onBusy: (busy: boolean) => void;
  onSaved: (user: User) => Promise<void>;
  onDenied: () => void;
}) {
  const [first, setFirst] = useState(user.first_name ?? "");
  const [last, setLast] = useState(user.last_name ?? "");
  return (
    <section>
      <h3>Datos personales</h3>
      <p className="muted">Correo (solo lectura): {user.email}</p>
      <Form
        submitIcon="check"
        text="Guardar cambios"
        reset={false}
        success={false}
        validate={validatePersonNames}
        submit={async (values) => {
          onBusy(true);
          try {
            const updated = await accountsApi.updateUser(user.id, {
              first_name: values.first_name.trim(),
              last_name: values.last_name.trim(),
            });
            onDirty(false);
            await onSaved(updated);
          } catch (error) {
            if (
              error instanceof ApiError &&
              [401, 403, 404].includes(error.status)
            )
              onDenied();
            throw error;
          } finally {
            onBusy(false);
          }
        }}
      >
        <div className="account-editor-fields">
          <Field
            name="first_name"
            label="Nombres"
            maxLength={150}
            value={first}
            onChange={(value) => {
              setFirst(value);
              onDirty(
                value !== (user.first_name ?? "") ||
                  last !== (user.last_name ?? ""),
              );
            }}
          />
          <Field
            name="last_name"
            label="Apellidos"
            maxLength={150}
            value={last}
            onChange={(value) => {
              setLast(value);
              onDirty(
                first !== (user.first_name ?? "") ||
                  value !== (user.last_name ?? ""),
              );
            }}
          />
        </div>
        <p className="muted">
          El nombre completo admite hasta 150 caracteres. El correo se conserva
          y no se puede modificar aquí.
        </p>
      </Form>
    </section>
  );
}
