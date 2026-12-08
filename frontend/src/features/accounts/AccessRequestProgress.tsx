import type { components } from "../../contract";
import { UiIcon } from "../../shared/ui/UiIcon";

export function AccessRequestProgress({
  request,
}: {
  request: components["schemas"]["AdministrativeAccessRequest"];
}) {
  const activated = request.account?.invitation.state === "activated";
  const approved = request.status === "approved";
  const rejected = request.status === "rejected";
  const steps = [
    { label: "Correo confirmado", done: !!request.verified_at },
    {
      label: rejected ? "Solicitud rechazada" : "Revisión administrativa",
      done: approved || rejected,
    },
    { label: "Cuenta activada", done: activated },
  ];
  const current = activated ? 2 : approved ? 2 : 1;
  return (
    <section className="request-progress" aria-label="Progreso de la solicitud">
      <ol>
        {steps.map((step, index) => (
          <li
            key={index}
            data-complete={step.done}
            aria-current={index === current ? "step" : undefined}
          >
            <UiIcon name={step.done ? "check" : "clock"} />
            <span>
              {step.label}
              <small>
                {step.done
                  ? "Completado"
                  : rejected
                    ? "No procede"
                    : "Pendiente"}
              </small>
            </span>
          </li>
        ))}
      </ol>
      {approved && !activated && (
        <p>
          La aprobación habilita la invitación. La activación se completa cuando
          la persona acepta el enlace y elige su contraseña.
        </p>
      )}
    </section>
  );
}
