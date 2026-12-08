import { MasterVersionActions } from "./MasterVersionActions";
import { useState } from "react";
import { MasterActivity } from "./MasterActivity";
import type { TransferProgress } from "../../shared/api/transfer";
import { TransferStatus } from "../../shared/ui/TransferStatus";
import { SemanticBadge } from "../../shared/ui/SemanticBadge";
import { Notice } from "../../shared/ui/feedback";
import {
  hasOperation,
  type MasterDetail,
  type PeriodTree,
  type Source,
} from "./model";
import {
  versionEntries,
  displayMasterDate,
  type MasterListEntry,
} from "./versionEntries";
import { periodLabel } from "./periods";
import { mastersApi } from "./api";
import { saveWorkbook } from "./download";
import { useMasterAction } from "./useMasterAction";
import { UiIcon } from "../../shared/ui/UiIcon";
import { MasterLegendHelp } from "./MasterLegendHelp";
import { MasterDiscardDialog } from "./MasterDiscardDialog";
import {
  TableColumnHeader,
  useTableColumns,
} from "../../shared/ui/TableColumns";
const definitions = [
  { id: "period", label: "Periodo", width: 140 },
  { id: "name", label: "Nombre", width: 260 },
  { id: "state", label: "Estado", width: 160 },
  { id: "author", label: "Autor", width: 260 },
  { id: "date", label: "Fecha", width: 190 },
  { id: "updated", label: "Última modificación", width: 210 },
  { id: "actions", label: "Acciones", width: 300, minWidth: 300 },
];
const dailyDefinitions = definitions.map((column) =>
  column.id === "period"
    ? { ...column, label: "Fecha del archivo", width: 174 }
    : column.id === "date"
      ? { ...column, label: "Registro" }
      : column,
);

const removal = {
  draft: {
    kind: "borrador",
    label: "Descartar borrador",
    success: "Borrador descartado.",
    description: "Retira el borrador y sus cargas pendientes.",
  },
  source: {
    kind: "fuente",
    label: "Eliminar archivo",
    success: "Archivo retirado del listado activo.",
    description: "Retira la fuente del listado activo y conserva el original.",
  },
  version: {
    kind: "versión",
    label: "Eliminar versión",
    success: "Versión retirada del listado activo.",
    description:
      "Retira la versión del listado activo y conserva su historial.",
  },
} as const;

function removalRevision(master: MasterDetail, row: MasterListEntry) {
  if (row.kind === "source")
    return master.can_archive_source ? master.revision : undefined;
  if (row.kind === "version")
    return master.can_archive_version ? master.revision : undefined;
  return master.can_discard_draft && !row.closed ? row.revision : undefined;
}

export function MasterVersionsTable({
  master,
  periods,
  context,
  onRevision,
  onImportSource,
  userId,
  onRemoved,
}: {
  master: MasterDetail;
  periods: PeriodTree;
  context: string;
  onRevision: (version: { id: string; period: string }) => void;
  onImportSource: (source: Source) => void;
  userId?: string;
  onRemoved?: (message: string) => void;
}) {
  const action = useMasterAction(context);
  const [progress, setProgress] = useState<TransferProgress>();
  const [activity, setActivity] = useState<{ context: string; key: string }>();
  const [removing, setRemoving] = useState<{
    context: string;
    row: MasterListEntry;
    revision: number;
  }>();
  const daily = master.period_granularity === "day";
  const EntryGroup = daily ? "details" : "div";
  const columns = daily ? dailyDefinitions : definitions;
  const layout = useTableColumns(
    columns,
    userId
      ? {
          userId,
          tableId: `versions:${master.id}`,
          authorization: JSON.stringify(master.available_operations),
        }
      : undefined,
  );
  const rows = versionEntries(periods, master.name);
  const target =
    onRemoved &&
    removing?.context === context &&
    removalRevision(master, removing.row) !== undefined
      ? removing
      : undefined;
  const selected =
    master.can_view_activity && activity?.context === context
      ? rows.find((row) => `${row.kind}:${row.id}` === activity.key)
      : undefined;
  const years = [...new Set(periods.results.map((entry) => entry.year))].sort(
    (a, b) => b - a,
  );
  return (
    <section
      aria-label={daily ? "Versiones por fecha" : "Versiones por periodo"}
      className="master-versions"
    >
      <Notice message={action.error} error />
      <TransferStatus progress={progress} />
      <div className="master-version-table-preferences">
        <button className="secondary" onClick={layout.reset}>
          Restablecer anchos
        </button>
        <span role="status">{layout.message}</span>
      </div>
      {years.map((year) => {
        const yearRows = rows.filter((row) =>
          row.period.startsWith(String(year)),
        );
        const count = `${yearRows.length} ${yearRows.length === 1 ? "archivo" : "archivos"}`;
        const groups = daily
          ? [...new Set(yearRows.map((row) => row.period.slice(0, 7)))].sort(
              (a, b) => b.localeCompare(a),
            )
          : [String(year)];
        const removableKinds = new Set(
          onRemoved
            ? yearRows
                .filter((row) => removalRevision(master, row) !== undefined)
                .map((row) => row.kind)
            : [],
        );
        const actions = [
          ...(hasOperation(master, "read")
            ? [
                {
                  icon: "eye",
                  label: "Ver",
                  tone: "view",
                  description: "Abre la consulta de solo lectura.",
                } as const,
              ]
            : []),
          ...(hasOperation(master, "edit")
            ? [
                {
                  icon: "edit",
                  label: "Editar",
                  tone: "edit",
                  description: "Abre el borrador o prepara una copia editable.",
                } as const,
              ]
            : []),
          ...(hasOperation(master, "import") &&
          yearRows.some((row) => row.kind === "draft" && !row.closed)
            ? [
                {
                  icon: "upload",
                  label: "Importar",
                  tone: "manage",
                  description:
                    "Prepara una revisión de los datos antes de confirmar.",
                } as const,
              ]
            : []),
          ...(hasOperation(master, "export")
            ? [
                {
                  icon: "download",
                  label: "Exportar",
                  tone: "view",
                  description: "Descarga los datos autorizados.",
                } as const,
              ]
            : []),
          ...(master.can_view_activity
            ? [
                {
                  icon: "audit",
                  label: "Actividad",
                  tone: "view",
                  description:
                    "Muestra las fechas y personas registradas para el archivo.",
                } as const,
              ]
            : []),
          ...Array.from(removableKinds, (kind) => ({
            icon: "trash" as const,
            tone: "remove" as const,
            label: removal[kind].label,
            description: removal[kind].description,
          })),
        ];
        return (
          <details
            key={`${context}:${master.id}:${year}`}
            className="master-year-group"
          >
            <summary aria-label={`${year} · ${count}`}>
              <span className="master-year-icon">
                <UiIcon name="layers" />
              </span>
              <span className="master-year-label">{year}</span>
              <span className="master-year-count">{count}</span>
              <span className="master-year-toggle" aria-hidden="true">
                <span className="master-year-show">
                  {daily ? "Ver meses" : "Ver archivos"}
                </span>
                <span className="master-year-hide">
                  {daily ? "Ocultar meses" : "Ocultar archivos"}
                </span>
                <span className="master-year-chevron">
                  <UiIcon name="chevron" />
                </span>
              </span>
            </summary>
            <div className={daily ? "master-months" : "master-year-entries"}>
              {groups.map((group) => {
                const entries = daily
                  ? yearRows.filter((row) => row.period.slice(0, 7) === group)
                  : yearRows;
                const label = daily ? periodLabel(group) : group;
                const monthCount = `${entries.length} ${entries.length === 1 ? "archivo" : "archivos"}`;
                return (
                  <EntryGroup
                    key={group}
                    className={daily ? "master-month-group" : undefined}
                  >
                    {daily && (
                      <summary aria-label={`${label} · ${monthCount}`}>
                        <span className="master-month-icon">
                          <UiIcon name="calendar" />
                        </span>
                        <span className="master-month-label">{label}</span>
                        <span className="master-year-count">{monthCount}</span>
                        <span className="master-year-toggle" aria-hidden="true">
                          <span className="master-month-show">
                            Ver archivos
                          </span>
                          <span className="master-month-hide">
                            Ocultar archivos
                          </span>
                          <span className="master-year-chevron">
                            <UiIcon name="chevron" />
                          </span>
                        </span>
                      </summary>
                    )}
                    <div
                      className="master-versions-scroll"
                      tabIndex={0}
                      aria-label={`Archivos de ${label}, desplazamiento horizontal`}
                    >
                      <table
                        className="master-versions-table presentation-table"
                        style={{ width: layout.total, minWidth: layout.total }}
                        aria-label={`Archivos de ${label}`}
                      >
                        <thead>
                          <tr>
                            {columns.map((column) => (
                              <TableColumnHeader
                                key={column.id}
                                column={column}
                                layout={layout}
                              >
                                {column.id === "state" ||
                                column.id === "actions" ? (
                                  <span className="master-version-column-label">
                                    {column.label}
                                    {column.id === "state" ? (
                                      <MasterLegendHelp kind="estados" />
                                    ) : (
                                      <MasterLegendHelp
                                        kind="acciones"
                                        actions={actions}
                                      />
                                    )}
                                  </span>
                                ) : (
                                  column.label
                                )}
                              </TableColumnHeader>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {entries.map((row) => {
                            const revision = removalRevision(master, row);
                            return (
                              <tr key={`${row.kind}:${row.id}`}>
                                <td>
                                  {daily
                                    ? row.period.split("-").reverse().join("/")
                                    : periodLabel(row.period)}
                                </td>
                                <td>
                                  <span className="master-entry-name">
                                    {row.name}
                                  </span>
                                </td>
                                <td>
                                  <SemanticBadge
                                    label={row.state}
                                    tone={
                                      row.state === "Publicado"
                                        ? "success"
                                        : row.state === "Validado"
                                          ? "success"
                                          : row.state === "Fuente registrada"
                                            ? "info"
                                            : "warning"
                                    }
                                    icon={
                                      row.state === "Fuente registrada"
                                        ? "file"
                                        : row.state === "Borrador"
                                          ? "edit"
                                          : "check"
                                    }
                                  />
                                </td>
                                <td>
                                  <span className="master-entry-author">
                                    {row.authorLabel}:{" "}
                                    {row.author ?? "No registrado"}
                                  </span>
                                </td>
                                <td>
                                  {row.date ? (
                                    <time dateTime={row.date}>
                                      {displayMasterDate(row.date)}
                                    </time>
                                  ) : (
                                    <span className="muted">No registrado</span>
                                  )}
                                </td>
                                <td>
                                  {row.kind === "source" ? (
                                    <span className="muted">
                                      Original conservado
                                    </span>
                                  ) : row.changedAt ? (
                                    <>
                                      <time dateTime={row.changedAt}>
                                        {displayMasterDate(row.changedAt)}
                                      </time>
                                      <small>
                                        {row.kind === "version"
                                          ? "Publicación"
                                          : (row.changedBy ??
                                            "Autor no registrado")}
                                      </small>
                                    </>
                                  ) : (
                                    <span className="muted">No registrado</span>
                                  )}
                                </td>
                                <td>
                                  <MasterVersionActions
                                    master={master}
                                    row={row}
                                    busy={action.busy}
                                    onActivity={() =>
                                      setActivity({
                                        context,
                                        key: `${row.kind}:${row.id}`,
                                      })
                                    }
                                    onRevision={() => onRevision(row)}
                                    onImportSource={onImportSource}
                                    removal={
                                      onRemoved && revision !== undefined
                                        ? {
                                            label: removal[row.kind].label,
                                            onClick: () =>
                                              setRemoving({
                                                context,
                                                row,
                                                revision,
                                              }),
                                          }
                                        : undefined
                                    }
                                    onExport={() =>
                                      void action
                                        .run(async (ensureCurrent) => {
                                          setProgress({
                                            phase: "preparing",
                                            loaded: 0,
                                            total: null,
                                          });
                                          const blob =
                                            row.kind === "version"
                                              ? await mastersApi.exportVersion(
                                                  master.id,
                                                  row.id,
                                                  setProgress,
                                                  action.signal,
                                                )
                                              : row.kind === "source"
                                                ? await mastersApi.exportSource(
                                                    master.id,
                                                    row.id,
                                                    setProgress,
                                                    action.signal,
                                                  )
                                                : await mastersApi.exportDraft(
                                                    master.id,
                                                    row.id,
                                                    setProgress,
                                                    action.signal,
                                                  );
                                          ensureCurrent();
                                          saveWorkbook(
                                            blob,
                                            `maestra-${daily ? "personal-" : ""}${row.period}.xlsx`,
                                          );
                                        })
                                        .catch(() => {})
                                        .finally(() => setProgress(undefined))
                                    }
                                  />
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </EntryGroup>
                );
              })}
            </div>
          </details>
        );
      })}
      {!rows.length && (
        <p>No hay fuentes, borradores ni publicaciones registradas.</p>
      )}
      {selected && (
        <MasterActivity row={selected} onClose={() => setActivity(undefined)} />
      )}
      {target && (
        <MasterDiscardDialog
          kind={removal[target.row.kind].kind}
          name={target.row.name}
          period={target.row.period}
          onClose={() => setRemoving(undefined)}
          onConfirm={async (reason) => {
            const { row, revision } = target;
            if (row.kind === "draft")
              await mastersApi.discardDraft(master.id, row.id, revision);
            else
              await mastersApi.archiveEntry(
                master.id,
                row.kind,
                row.id,
                revision,
                reason,
              );
            setRemoving(undefined);
            onRemoved?.(removal[row.kind].success);
          }}
        />
      )}
    </section>
  );
}
