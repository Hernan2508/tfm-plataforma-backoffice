import { useState } from "react";
import { api, ApiError, type Me } from "../../shared/api/accessClient";
import { permissionsKey } from "../../shared/access/permissions";
import { Field, Form } from "../../shared/ui/forms";
import { useLoad } from "../../shared/hooks/useLoad";
import type { components } from "../../contract";
import { accountsApi } from "./api";
import { accountFieldLabels } from "./formLabels";
import { InvitationAreas, invitationAreas } from "./InvitationAreas";
import {
  InvitationAreaAccess,
  type InvitationAssignment,
} from "./InvitationAreaAccess";
import { InvitationReview } from "./InvitationReview";
import {
  acceptsRealInvitationAddress,
  invitationError,
  validateInvitation,
} from "./invitationValidation";
type Options = components["schemas"]["UserInvitationOptions"];
type Props = { me: Me; onSuccess: () => void | Promise<void> };
export function InvitationForm(props: Props) {
  const areas = invitationAreas(props.me);
  if (!areas.length) return null;
  const context = JSON.stringify([
    props.me.user.id,
    props.me.user.scope_id,
    api.sessionGeneration(),
    permissionsKey(props.me),
    areas,
    props.me.configuration?.mail_policy,
  ]);
  return <InvitationContainer key={context} {...props} />;
}
function InvitationContainer(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="card"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Invitar usuario</summary>
      {open && <InvitationOptions {...props} />}
    </details>
  );
}
function InvitationOptions(props: Props) {
  const options = useLoad(
    JSON.stringify([
      "invitation-options",
      props.me.user.id,
      api.sessionGeneration(),
      permissionsKey(props.me),
    ]),
    (signal) => accountsApi.invitationOptions(signal),
  );
  if (options.busy)
    return <p role="status">Cargando áreas, roles y permisos disponibles…</p>;
  if (options.error)
    return (
      <div>
        <p role="alert">
          No pudimos cargar las opciones autorizadas para la invitación.
        </p>
        <button type="button" className="secondary" onClick={options.reload}>
          Reintentar opciones
        </button>
      </div>
    );
  if (!options.data) return null;
  const allowed = new Set(
    invitationAreas(props.me).map((context) => context.area.id),
  );
  const data = {
    ...options.data,
    areas: options.data.areas.filter((area) => allowed.has(area.area.id)),
  };
  if (!data.areas.length)
    return <p>No hay áreas autorizadas para invitar usuarios.</p>;
  return (
    <InvitationFormContext
      key={JSON.stringify(data)}
      {...props}
      options={data}
    />
  );
}
function InvitationFormContext({
  me,
  onSuccess,
  options,
}: { options: Options } & Props) {
  const primary = invitationAreas(me).find(
    (context) => context.scope_id === me.user.scope_id,
  )?.area.id;
  const initial =
    options.areas.find((area) => area.area.id === primary)?.area.id ??
    options.areas[0].area.id;
  const [assignments, setAssignments] = useState<InvitationAssignment[]>([
    { area_id: initial, permissions: [] },
  ]);
  const [areaError, setAreaError] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const realRecipients = acceptsRealInvitationAddress(me);
  const update = (next: InvitationAssignment[]) => {
    setAssignments(next);
    setReviewed(false);
    setAreaError("");
  };
  return (
    <>
      <p className="muted">
        Configura el acceso por área. Se creará una cuenta y se solicitará una
        sola invitación.
      </p>
      <Form
        fieldLabels={{
          ...accountFieldLabels,
          area_assignments: "Accesos por área",
        }}
        text="Enviar invitación"
        submitIcon="mail"
        validate={(values) => {
          const error = !assignments.length
            ? "Selecciona al menos un área para la invitación."
            : assignments.some((value) => !value.role)
              ? "Selecciona un rol en cada área."
              : assignments.reduce(
                    (total, value) => total + value.permissions.length,
                    0,
                  ) > 500
                ? "La invitación admite como máximo 500 permisos."
                : !reviewed
                  ? "Revisa y confirma los accesos antes de enviar."
                  : "";
          setAreaError(error);
          return error
            ? { message: error, fields: {} }
            : validateInvitation(values, !realRecipients);
        }}
        success="Usuario creado. Invitación solicitada; consulta el estado del envío en su ficha."
        onSuccess={onSuccess}
        submit={async (values) => {
          try {
            const area_assignments = assignments.map((value) => {
              if (!value.role)
                throw new Error("Selecciona un rol en cada área.");
              return { ...value, role: value.role };
            });
            await accountsApi.createUser({
              first_name: values.first_name.trim(),
              last_name: values.last_name.trim(),
              email: values.email.trim(),
              area_assignments,
            });
            setAssignments([{ area_id: initial, permissions: [] }]);
            setReviewed(false);
          } catch (error) {
            if (error instanceof ApiError) {
              const messages = Object.entries(error.fields)
                .filter(([key]) => key.startsWith("area_assignments"))
                .flatMap(([, messages]) => messages);
              if (messages.length) setAreaError(messages.join(" "));
            }
            throw invitationError(error);
          }
        }}
      >
        <div className="filters">
          <Field
            name="first_name"
            label="Nombres"
            maxLength={150}
            onChange={() => setReviewed(false)}
          />
          <Field
            name="last_name"
            label="Apellidos"
            maxLength={150}
            onChange={() => setReviewed(false)}
          />
        </div>
        <Field
          name="email"
          label="Correo electrónico"
          type="email"
          maxLength={254}
          onChange={() => setReviewed(false)}
          hint={
            realRecipients
              ? "Admite direcciones reales válidas. Las direcciones .test se capturan exclusivamente en el buzón de pruebas."
              : "Modo de pruebas: utiliza únicamente direcciones terminadas en .test."
          }
        />
        <InvitationAreas
          areas={options.areas}
          selected={assignments.map((value) => value.area_id)}
          error={areaError}
          onChange={(ids) =>
            update(
              ids.map(
                (area_id) =>
                  assignments.find((value) => value.area_id === area_id) ?? {
                    area_id,
                    permissions: [],
                  },
              ),
            )
          }
        />
        {assignments.map((value) => {
          const area = options.areas.find(
            (area) => area.area.id === value.area_id,
          );
          return area ? (
            <InvitationAreaAccess
              key={value.area_id}
              area={area}
              templates={options.role_templates}
              value={value}
              onChange={(next) =>
                update(
                  assignments.map((value) =>
                    value.area_id === next.area_id ? next : value,
                  ),
                )
              }
            />
          ) : null;
        })}
        <InvitationReview areas={options.areas} assignments={assignments} />
        <label className="check">
          <input
            type="checkbox"
            checked={reviewed}
            onChange={(event) => setReviewed(event.target.checked)}
          />
          He revisado las áreas, los roles y los permisos seleccionados.
        </label>
      </Form>
    </>
  );
}
