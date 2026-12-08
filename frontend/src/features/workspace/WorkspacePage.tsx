import { Link, useParams } from "react-router";
import { masterDrafts } from "./masterDefinitions";
import type { WorkspaceSection } from "./model";
import { Denied, PageHeading } from "../../shared/ui/feedback";
import { UiIcon } from "../../shared/ui/UiIcon";

export function WorkspacePage({
  section,
  sections,
}: {
  section: string;
  sections: WorkspaceSection[];
}) {
  const { slug } = useParams();
  const category = sections.find((item) => item.id === section)!;
  if (!category.allowed) return <Denied />;
  const draft = slug
    ? masterDrafts.find((item) => item.slug === slug)
    : undefined;
  if (slug && !draft)
    return (
      <PageHeading
        title="Borrador no encontrado"
        detail="Selecciona una definición disponible."
      />
    );
  if (draft)
    return (
      <section>
        <PageHeading
          title={draft.label}
          detail="Definición inicial para revisión."
        />
        <div className="card">
          <span className="badge">Borrador</span>
          <p>{draft.detail}</p>
          <p className="muted">
            Esta vista describe la finalidad de la maestra. No contiene
            registros ni permite importar, editar o publicar datos.
          </p>
        </div>
        <Link to="/masters/drafts">Volver a Maestras</Link>
      </section>
    );
  return (
    <section>
      <PageHeading title={category.label} detail={category.detail} />
      {category.status === "Próximamente" ? (
        <div className="card">
          <span className="badge">Próximamente</span>
          <p>
            {section === "etl"
              ? "Este espacio reunirá los procesos de integración de información y preparación de cargas."
              : "Este espacio reunirá la consulta y generación de reportes."}
          </p>
          <p className="muted">
            Próximamente podrás consultar las opciones disponibles en esta
            sección.
          </p>
        </div>
      ) : (
        <>
          <div className="home-links">
            {category.links.map((item) => (
              <Link className="home-link" key={item.path} to={item.path}>
                <span className="home-link-icon">
                  <UiIcon name={item.icon} />
                </span>
                <span>
                  <strong>{item.label}</strong>
                  <small>{item.detail}</small>
                  {item.path.includes("/drafts/") && (
                    <span className="badge">Borrador</span>
                  )}
                </span>
                <UiIcon name="arrow" />
              </Link>
            ))}
          </div>
          {section === "masters" && (
            <p className="muted">
              Estas maestras están en preparación. Su gestión estará disponible
              después de validar su estructura y sus reglas.
            </p>
          )}
        </>
      )}
    </section>
  );
}
