import { useId, useLayoutEffect, useRef } from "react";
import { capabilityModules } from "../../shared/access/capabilityModules";
import { labels } from "../../shared/access/permissions";
import { UiIcon } from "../../shared/ui/UiIcon";
import {
  accessPermissionKey,
  type AccessPermission,
} from "./organizationModel";
import "./AccessPermissionChoices.css";

const moduleOrder = ["accounts.", "masters.", "capabilities.", "audit."];
const modules = [...capabilityModules].sort(
  (left, right) =>
    moduleOrder.indexOf(left.prefix) - moduleOrder.indexOf(right.prefix),
);

export function AccessPermissionChoices({
  options,
  selected,
  onChange,
  disabled = false,
  resources = [],
  areaLabel = "actual",
}: {
  options: AccessPermission[];
  selected: AccessPermission[];
  onChange: (permissions: AccessPermission[]) => void;
  disabled?: boolean;
  resources?: { id: string; name: string }[];
  areaLabel?: string;
}) {
  const id = useId();
  const allCheckbox = useRef<HTMLInputElement>(null);
  const editable = [
    ...new Map(
      options.map((option) => [accessPermissionKey(option), option]),
    ).values(),
  ];
  const selectedKeys = new Set(selected.map(accessPermissionKey));
  const editableSelected = editable.filter((option) =>
    selectedKeys.has(accessPermissionKey(option)),
  ).length;
  const allSelected =
    editable.length > 0 && editableSelected === editable.length;
  const partial = editableSelected > 0 && !allSelected;
  useLayoutEffect(() => {
    if (allCheckbox.current) allCheckbox.current.indeterminate = partial;
  }, [partial, disabled]);
  const assign = (available: AccessPermission[]) =>
    onChange([
      ...selected,
      ...available
        .filter((option) => !selectedKeys.has(accessPermissionKey(option)))
        .map((option) => ({ ...option, delegable: false })),
    ]);
  return (
    <div className="access-permission-modules">
      {!disabled && editable.length > 0 && (
        <div className="access-permission-all">
          <label className="check">
            <input
              ref={allCheckbox}
              type="checkbox"
              checked={allSelected}
              aria-checked={partial ? "mixed" : allSelected}
              aria-describedby={`${id}-area-scope`}
              onChange={(event) => {
                if (event.target.checked) assign(editable);
                else {
                  const keys = new Set(editable.map(accessPermissionKey));
                  onChange(
                    selected.filter(
                      (permission) =>
                        !keys.has(accessPermissionKey(permission)),
                    ),
                  );
                }
              }}
            />
            Seleccionar todos los permisos disponibles
          </label>
          <span id={`${id}-area-scope`}>
            Área {areaLabel} · {editableSelected} de {editable.length}{" "}
            seleccionados
          </span>
        </div>
      )}
      {modules.map((module) => {
        const available = editable.filter((option) =>
          option.capability.startsWith(module.prefix),
        );
        if (!available.length) return null;
        const count = available.filter((option) =>
          selectedKeys.has(accessPermissionKey(option)),
        ).length;
        const complete = count === available.length;
        const groups =
          module.prefix === "masters."
            ? [...new Set(available.map((option) => option.resource_id))].map(
                (resourceId) => ({
                  key: resourceId ?? "area",
                  name: resourceId
                    ? (resources.find((resource) => resource.id === resourceId)
                        ?.name ?? "Maestra autorizada (nombre no consultable)")
                    : "Acciones del área",
                  options: available.filter(
                    (option) => option.resource_id === resourceId,
                  ),
                }),
              )
            : [{ key: module.prefix, name: undefined, options: available }];
        const countId = `${id}-${module.prefix}-count`;
        const assignLabel =
          module.prefix === "masters."
            ? complete
              ? "Todas las maestras asignadas"
              : "Asignar a todas las maestras"
            : `${complete ? "Todos asignados" : "Asignar todos"} en ${module.title}`;
        return (
          <details className="access-permission-module" key={module.prefix}>
            <summary aria-label={module.title} aria-describedby={countId}>
              <span className="access-module-icon">
                <UiIcon name={module.icon} />
              </span>
              <strong>{module.title}</strong>
              <span className="access-module-count" id={countId}>
                {count} de {available.length} seleccionados
              </span>
              <span className="access-module-chevron" aria-hidden="true">
                <UiIcon name="chevron" />
              </span>
            </summary>
            <div
              className="access-module-body"
              role="group"
              aria-label={`Permisos de ${module.title}`}
            >
              {!disabled && (
                <div className="access-module-tools">
                  <p>
                    Selecciona las acciones de esta sección. Permitir que las
                    conceda a otras personas se marca por separado.
                  </p>
                  <button
                    type="button"
                    className="secondary"
                    disabled={complete}
                    aria-label={assignLabel}
                    onClick={() => assign(available)}
                  >
                    <UiIcon name="check" />
                    {module.prefix === "masters."
                      ? assignLabel
                      : complete
                        ? "Todos asignados"
                        : "Asignar todos"}
                  </button>
                </div>
              )}
              {groups.map((group) => {
                const OptionsGroup = group.name ? "details" : "div";
                const selectedCount = group.options.filter((option) =>
                  selectedKeys.has(accessPermissionKey(option)),
                ).length;
                const groupComplete = selectedCount === group.options.length;
                const resourceCountId = `${id}-${module.prefix}-${group.key}-count`;
                return (
                  <OptionsGroup
                    className={
                      group.name ? "access-permission-resource" : undefined
                    }
                    key={group.key}
                  >
                    {group.name && (
                      <summary
                        aria-label={group.name}
                        aria-describedby={resourceCountId}
                      >
                        <span className="access-module-icon">
                          <UiIcon name="matrix" />
                        </span>
                        <span className="access-resource-name">
                          {group.name}
                        </span>
                        <span
                          className="access-module-count"
                          id={resourceCountId}
                        >
                          {selectedCount} de {group.options.length}
                        </span>
                        <span
                          className="access-module-chevron"
                          aria-hidden="true"
                        >
                          <UiIcon name="chevron" />
                        </span>
                      </summary>
                    )}
                    <div
                      className={
                        group.name ? "access-resource-body" : undefined
                      }
                      role={group.name ? "group" : undefined}
                      aria-label={
                        group.name ? `Permisos de ${group.name}` : undefined
                      }
                    >
                      {group.name && !disabled && (
                        <div className="access-resource-tools">
                          <button
                            type="button"
                            className="secondary"
                            disabled={groupComplete}
                            aria-label={`${groupComplete ? "Todos asignados" : "Asignar todos"} en ${group.name}`}
                            onClick={() => assign(group.options)}
                          >
                            <UiIcon name="check" />
                            {groupComplete
                              ? "Todos asignados"
                              : "Asignar todos"}
                          </button>
                        </div>
                      )}
                      {group.options.map((option) => {
                        const key = accessPermissionKey(option);
                        const current = selected.find(
                          (permission) =>
                            accessPermissionKey(permission) === key,
                        );
                        const replace = (value?: AccessPermission) =>
                          onChange([
                            ...selected.filter(
                              (permission) =>
                                accessPermissionKey(permission) !== key,
                            ),
                            ...(value ? [value] : []),
                          ]);
                        return (
                          <div className="access-permission-option" key={key}>
                            <label className="check">
                              <input
                                type="checkbox"
                                disabled={disabled}
                                checked={!!current}
                                onChange={(event) =>
                                  replace(
                                    event.target.checked
                                      ? { ...option, delegable: false }
                                      : undefined,
                                  )
                                }
                              />
                              {option.capability === "masters.delegate"
                                ? "Cambiar responsable"
                                : labels[option.capability]}
                            </label>
                            {option.delegable && current && (
                              <label className="check access-delegable">
                                <input
                                  type="checkbox"
                                  disabled={disabled}
                                  checked={current.delegable}
                                  onChange={(event) =>
                                    replace({
                                      ...current,
                                      delegable: event.target.checked,
                                    })
                                  }
                                />
                                Puede conceder esta acción a otras personas
                              </label>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </OptionsGroup>
                );
              })}
            </div>
          </details>
        );
      })}
    </div>
  );
}
