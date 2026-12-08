import { TableIconAction } from "../../shared/ui/TableActions";
import { hasOperation, type MasterDetail, type Source } from "./model";
import type { MasterListEntry } from "./versionEntries";
export function MasterVersionActions({
  master,
  row,
  busy,
  onRevision,
  onImportSource,
  onExport,
  onActivity,
  removal,
}: {
  master: MasterDetail;
  row: MasterListEntry;
  busy: boolean;
  onRevision: () => void;
  onImportSource: (source: Source) => void;
  onExport: () => void;
  onActivity: () => void;
  removal?: { label: string; onClick: () => void };
}) {
  return (
    <div className="master-version-actions">
      {master.can_view_activity && (
        <TableIconAction
          icon="audit"
          label="Actividad"
          title={`Actividad de ${row.name}`}
          tone="view"
          onClick={onActivity}
        />
      )}
      {hasOperation(master, "read") && (
        <TableIconAction
          icon="eye"
          label="Ver"
          title={`Ver ${row.name}`}
          tone="view"
          to={`/masters/${master.id}/${row.kind === "source" ? "sources" : row.kind === "version" ? "versions" : "drafts"}/${row.id}/view`}
        />
      )}
      {row.kind === "draft" && !row.closed && hasOperation(master, "edit") && (
        <TableIconAction
          icon="edit"
          label="Editar"
          title="Editar"
          tone="edit"
          to={`/masters/${master.id}/drafts/${row.id}`}
        />
      )}
      {row.kind === "draft" &&
        !row.closed &&
        hasOperation(master, "import") && (
          <TableIconAction
            icon="upload"
            label="Importar"
            title={`Importar en ${row.name}`}
            tone="manage"
            to={`/masters/${master.id}/drafts/${row.id}#importar`}
          />
        )}
      {row.kind === "version" && hasOperation(master, "edit") && (
        <TableIconAction
          icon="edit"
          label="Editar"
          title="Editar"
          tone="edit"
          onClick={onRevision}
        />
      )}
      {row.source &&
        hasOperation(master, "import") &&
        hasOperation(master, "edit") && (
          <TableIconAction
            icon="edit"
            label="Editar"
            title="Editar"
            tone="edit"
            onClick={() => onImportSource(row.source!)}
          />
        )}
      {hasOperation(master, "export") && (
        <TableIconAction
          icon="download"
          label="Exportar"
          title={`Exportar ${row.name}`}
          tone="view"
          disabled={busy}
          onClick={onExport}
        />
      )}
      {removal && (
        <TableIconAction
          icon="trash"
          label={removal.label}
          title={removal.label}
          tone="remove"
          disabled={busy}
          onClick={removal.onClick}
        />
      )}
    </div>
  );
}
