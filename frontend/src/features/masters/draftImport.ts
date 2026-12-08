import { mastersApi } from "./api";
import type { Draft, Source } from "./model";
import type { ProgressListener } from "../../shared/api/transfer";
export type DraftImportInput = { source: Source } | { file: File };
export function validateMasterFile(file: File) {
  if (
    !file.size ||
    file.size > 16 * 1024 * 1024 ||
    !/\.(csv|xlsx)$/i.test(file.name)
  )
    return "Elige un archivo CSV o XLSX de hasta 16 MiB.";
  return "";
}
export function fileImportBody(revision: number, file: File) {
  const body = new FormData();
  body.set("expected_revision", String(revision));
  body.set("mode", "replace");
  body.set("file", file);
  return body;
}
export function createDraftImport(
  masterId: string,
  draft: Draft,
  input: DraftImportInput,
  onProgress?: ProgressListener,
  signal?: AbortSignal,
) {
  return mastersApi.createImport(
    masterId,
    draft.id,
    "source" in input
      ? {
          expected_revision: draft.revision,
          source_id: input.source.id,
          mode: "replace",
        }
      : fileImportBody(draft.revision, input.file),
    onProgress,
    signal,
  );
}
