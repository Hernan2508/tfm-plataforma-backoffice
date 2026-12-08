import { useId, useState } from "react";
import type { Me } from "../../shared/api/accessClient";
import { SectionHeading } from "../../shared/ui/SectionHeading";
import { UiIcon } from "../../shared/ui/UiIcon";
import { labels, scopeLabel } from "../../shared/access/permissions";
import { capabilityModules } from "../../shared/access/capabilityModules";
import { personalDate } from "../../shared/personalTime";
const functionDescriptions = {
  "accounts.": {
    title: "Gestión de usuarios",
    detail: "Acciones sobre las cuentas de otras personas.",
  },
  "capabilities.": {
    title: "Administración de accesos",
    detail:
      "Consultar, asignar o retirar acciones autorizadas a otras personas.",
  },
  "masters.": {
    title: "Trabajo con maestras",
    detail: "Acciones sobre los datos y las versiones de cada maestra.",
  },
  "audit.": {
    title: "Consulta de actividad",
    detail: "Ver el registro de operaciones y cambios.",
  },
};
const ownActionLabels = {
  ...labels,
  "accounts.read": "Ver usuarios",
  "accounts.update": "Editar nombres de usuarios",
  "capabilities.read": "Ver las acciones autorizadas a otras personas",
  "capabilities.grant": "Asignar acciones a otras personas",
  "capabilities.revoke": "Retirar acciones a otras personas",
  "masters.read": "Consultar datos de la maestra",
  "masters.edit": "Editar registros de la maestra",
  "masters.import": "Importar registros a la maestra",
  "masters.structure": "Modificar columnas de la maestra",
  "masters.publish": "Publicar versiones de la maestra",
  "masters.export": "Exportar datos de la maestra",
};
export function ProfileAccess({ me }: { me: Me }) {
  const [open, setOpen] = useState<string>();
  const [search, setSearch] = useState("");
  const [area, setArea] = useState("");
  const [moduleFilter, setModuleFilter] = useState("");
  const id = useId();
  const available = me.configuration?.permission_groups ?? [];
  const query = search.trim().toLocaleLowerCase("es");
  const groups = available
    .filter((group) => !area || group.scope_id === area)
    .map((group) => ({
      ...group,
      capabilities: group.capabilities.filter(
        (capability) =>
          (!moduleFilter || capability.startsWith(moduleFilter)) &&
          (!query ||
            `${ownActionLabels[capability]} ${group.resource_name ?? ""}`
              .toLocaleLowerCase("es")
              .includes(query)),
      ),
    }))
    .filter((group) => group.capabilities.length);
  const areas = [
    ...new Map(
      groups.map((group) => [group.scope_id, scopeLabel(group.scope_id, me)]),
    ),
  ];
  const areaOptions = [
    ...new Map(
      available.map((group) => [
        group.scope_id,
        scopeLabel(group.scope_id, me),
      ]),
    ),
  ];
  return (
    <section className="card profile-access">
      <SectionHeading
        icon="shield"
        title="Qué puedes hacer en la plataforma"
        detail="Consulta las opciones habilitadas para tu cuenta. Abre cada función para ver sus acciones y a qué personas o maestras se aplican."
      />
      <div className="filters profile-access-filters">
        <label htmlFor={`${id}-search`}>
          Buscar acción o maestra
          <input
            id={`${id}-search`}
            type="search"
            maxLength={150}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <label htmlFor={`${id}-area`}>
          Filtrar por área
          <select
            id={`${id}-area`}
            value={area}
            onChange={(event) => setArea(event.target.value)}
          >
            <option value="">Todas mis áreas</option>
            {areaOptions.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor={`${id}-module`}>
          Filtrar por módulo
          <select
            id={`${id}-module`}
            value={moduleFilter}
            onChange={(event) => setModuleFilter(event.target.value)}
          >
            <option value="">Todos los módulos</option>
            {capabilityModules.map((module) => (
              <option key={module.prefix} value={module.prefix}>
                {functionDescriptions[module.prefix].title}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="muted">
        Esta lista explica tu alcance efectivo. Publicar una maestra requiere el
        permiso de publicación y una designación vigente como responsable;
        disponer del permiso por sí solo no habilita la publicación.
      </p>
      {groups.length ? (
        <div className="profile-access-areas">
          {areas.map(([scopeId, scopeName], areaIndex) => (
            <section className="profile-access-area" key={scopeId}>
              <h3>
                <UiIcon name="users" />
                Área: {scopeName}
              </h3>
              <div className="profile-access-groups">
                {capabilityModules.map((module) => {
                  const entries = groups.filter(
                    (group) =>
                      group.scope_id === scopeId &&
                      group.capabilities.some((capability) =>
                        capability.startsWith(module.prefix),
                      ),
                  );
                  if (!entries.length) return null;
                  const groupKey = JSON.stringify([scopeId, module.prefix]);
                  const expanded =
                    !!query || !!area || !!moduleFilter || open === groupKey;
                  const panelId = `${id}-${areaIndex}-${module.prefix}`;
                  const description = functionDescriptions[module.prefix];
                  const count = new Set(
                    entries.flatMap((entry) =>
                      entry.capabilities.filter((capability) =>
                        capability.startsWith(module.prefix),
                      ),
                    ),
                  ).size;
                  return (
                    <section
                      className="profile-access-group"
                      key={module.prefix}
                    >
                      <h4>
                        <button
                          type="button"
                          className="profile-access-trigger"
                          aria-expanded={expanded}
                          aria-controls={panelId}
                          onClick={() =>
                            setOpen(expanded ? undefined : groupKey)
                          }
                        >
                          <span className="profile-access-icon">
                            <UiIcon name={module.icon} />
                          </span>
                          <span className="profile-access-title">
                            {description.title}
                            <small>{description.detail}</small>
                            <small>
                              {count}{" "}
                              {count === 1
                                ? "tipo de acción disponible"
                                : "tipos de acción disponibles"}
                            </small>
                          </span>
                          <UiIcon name="chevron" />
                        </button>
                      </h4>
                      <div
                        id={panelId}
                        hidden={!expanded}
                        className="profile-access-detail"
                      >
                        {entries.map((entry) => (
                          <section
                            className="profile-access-scope-group"
                            key={JSON.stringify([
                              entry.scope_id,
                              entry.resource_id,
                              entry.effective_scope,
                            ])}
                          >
                            <h5 className="profile-access-resource">
                              <UiIcon
                                name={entry.resource_id ? "catalog" : "users"}
                              />
                              <span>
                                {entry.resource_id
                                  ? `Maestra: ${entry.resource_name ?? "Maestra autorizada"}`
                                  : entry.effective_scope === "team"
                                    ? "Solo integrantes de tu grupo asignado"
                                    : "Alcance: área completa"}
                              </span>
                            </h5>
                            <ul>
                              {entry.capabilities
                                .filter((capability) =>
                                  capability.startsWith(module.prefix),
                                )
                                .map((capability) => (
                                  <li key={capability}>
                                    <UiIcon name="check" />
                                    <span>
                                      {ownActionLabels[capability]}
                                      {me.capabilities.some(
                                        (grant) =>
                                          grant.capability === capability &&
                                          grant.scope_id === entry.scope_id &&
                                          grant.resource_id ===
                                            entry.resource_id &&
                                          grant.delegable,
                                      ) && (
                                        <small>
                                          Puedes asignar este permiso a otras
                                          personas dentro del alcance
                                          autorizado.
                                        </small>
                                      )}
                                      <details className="profile-permission-provenance">
                                        <summary>Datos de asignación</summary>
                                        {me.capabilities
                                          .filter(
                                            (grant) =>
                                              grant.capability === capability &&
                                              grant.scope_id ===
                                                entry.scope_id &&
                                              grant.resource_id ===
                                                entry.resource_id,
                                          )
                                          .map((grant) => (
                                            <dl key={grant.id}>
                                              <dt>
                                                Fecha registrada · America/Lima
                                              </dt>
                                              <dd>
                                                {personalDate(grant.granted_at)}
                                              </dd>
                                              <dt>Autor de asignación</dt>
                                              <dd>
                                                {grant.granted_by_display_name ??
                                                  "Identidad no disponible"}
                                                {grant.granted_by && (
                                                  <details>
                                                    <summary>
                                                      Referencia técnica del
                                                      otorgante
                                                    </summary>
                                                    {grant.granted_by}
                                                  </details>
                                                )}
                                              </dd>
                                              <dt>Referencia de asignación</dt>
                                              <dd>
                                                {grant.id || "No registrada"}
                                              </dd>
                                            </dl>
                                          ))}
                                        {!me.capabilities.some(
                                          (grant) =>
                                            grant.capability === capability &&
                                            grant.scope_id === entry.scope_id &&
                                            grant.resource_id ===
                                              entry.resource_id,
                                        ) && (
                                          <p>
                                            Fecha, autor y referencia no
                                            disponibles en la respuesta
                                            autorizada.
                                          </p>
                                        )}
                                      </details>
                                    </span>
                                  </li>
                                ))}
                            </ul>
                          </section>
                        ))}
                      </div>
                    </section>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      ) : (
        <p>
          {available.length
            ? "No hay acciones autorizadas que coincidan con estos filtros."
            : "No hay acciones autorizadas para mostrar en estas funciones."}
        </p>
      )}
    </section>
  );
}
