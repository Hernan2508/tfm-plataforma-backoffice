import { useState } from "react";
import { UiIcon } from "../../shared/ui/UiIcon";
import { IdentityAvatar } from "../../shared/ui/IdentityAvatar";
import { hasOperation, type MasterDetail } from "./model";
import { MasterResponsibilitiesDialog } from "./MasterResponsibilitiesDialog";
export function MasterResponsiblesHeader({
  master,
  context,
  onChanged,
}: {
  master: MasterDetail;
  context: string;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section className="card master-identity">
      <div className="master-responsibility-overview">
        <span className="master-responsibility-symbol">
          <UiIcon name="users" />
        </span>
        <div className="master-responsibility-content">
          <h2>Responsables · {master.responsibles.length}</h2>
          {master.responsibles.length ? (
            <ul className="master-responsible-names">
              {master.responsibles.map((person) => (
                <li key={person.id}>
                  <IdentityAvatar name={person.display_name} />
                  <span>{person.display_name}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p>Sin responsables designados.</p>
          )}
          <p className="muted">
            Mantenimiento y publicación con validaciones y permisos vigentes.
          </p>
        </div>
      </div>
      <button
        className="master-action master-primary-action"
        onClick={() => setOpen(true)}
      >
        <UiIcon name="users" />
        {hasOperation(master, "delegate")
          ? "Gestionar responsables"
          : "Ver responsables"}
      </button>
      {open && (
        <MasterResponsibilitiesDialog
          key={`${context}:${master.id}`}
          masterId={master.id}
          name={master.name}
          context={context}
          onClose={(changed) => {
            setOpen(false);
            if (changed) onChanged();
          }}
        />
      )}
    </section>
  );
}
