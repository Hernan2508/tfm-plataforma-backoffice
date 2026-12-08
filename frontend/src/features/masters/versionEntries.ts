import type { PeriodTree, Source } from "./model";
export type MasterListEntry = {
  id: string;
  kind: "draft" | "version" | "source";
  period: string;
  name: string;
  state: string;
  closed: boolean;
  revision?: number;
  authorLabel: string;
  author: string | null;
  date: string | null;
  changedAt: string | null;
  changedBy: string | null;
  source?: Source;
};
export function versionEntries(
  periods: PeriodTree,
  masterName: string,
): MasterListEntry[] {
  return periods.results
    .flatMap((year) => year.periods)
    .sort((a, b) => b.period.localeCompare(a.period))
    .flatMap((entry) => [
      ...entry.versions.map((version): MasterListEntry => ({
        id: version.id,
        kind: "version",
        period: entry.period,
        name: `${masterName} · Versión ${version.version_number}`,
        state: "Publicado",
        closed: true,
        authorLabel: "Publicado por",
        author: version.published_by.display_name,
        date: version.published_at,
        changedAt: version.published_at,
        changedBy: version.published_by.display_name,
      })),
      ...entry.drafts
        .filter(
          (draft) =>
            draft.status !== "published" &&
            !entry.versions.some(
              (version) => version.source_draft_id === draft.id,
            ),
        )
        .map((draft): MasterListEntry => ({
          id: draft.id,
          kind: "draft",
          revision: draft.revision,
          period: entry.period,
          name: `${masterName} · Borrador · revisión ${draft.revision}`,
          state:
            draft.validated_revision === draft.revision &&
            draft.validation_summary.is_valid
              ? "Validado"
              : "Borrador",
          closed: false,
          authorLabel: "Creado por",
          author: draft.created_by?.display_name ?? null,
          date: draft.created_at,
          changedAt: draft.updated_at,
          changedBy: draft.updated_by?.display_name ?? null,
        })),
      ...(entry.sources ?? []).map((source): MasterListEntry => ({
        id: source.id,
        kind: "source",
        period: entry.period,
        name: source.name.replace(
          /^(Maestra_Personal_\d{8})_replica(\.csv)$/i,
          "$1$2",
        ),
        state: "Fuente registrada",
        closed: true,
        authorLabel: "Registrado por",
        author: source.registered_by?.display_name ?? null,
        date: source.registered_at,
        changedAt: null,
        changedBy: null,
        source,
      })),
    ]);
}
export function displayMasterDate(value: string) {
  return new Date(value).toLocaleString("es-PE", { timeZone: "America/Lima" });
}
