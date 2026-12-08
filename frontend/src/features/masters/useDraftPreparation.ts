import { useState } from "react";
import { useNavigate } from "react-router";
import type { Draft, MasterDetail } from "./model";
import { mastersApi } from "./api";
import { createDraftImport, type DraftImportInput } from "./draftImport";
import { useMasterAction } from "./useMasterAction";
import type { TransferProgress } from "../../shared/api/transfer";
export function useDraftPreparation(
  master: MasterDetail,
  context: string,
  onCreated: () => void,
) {
  const navigate = useNavigate();
  const [prepared, setPrepared] = useState<{
    draft: Draft;
    input?: DraftImportInput;
  }>();
  const action = useMasterAction(context);
  const [progress, setProgress] = useState<TransferProgress>();
  async function openPreview(
    draft: Draft,
    input: DraftImportInput,
    ensureCurrent: () => void,
  ) {
    let preview;
    try {
      preview = await createDraftImport(
        master.id,
        draft,
        input,
        setProgress,
        action.signal,
      );
    } finally {
      setProgress(undefined);
    }
    ensureCurrent();
    void navigate(
      `/masters/${master.id}/drafts/${draft.id}/imports/${preview.id}`,
    );
  }
  return {
    prepared,
    progress,
    busy: action.busy,
    error: action.error,
    create: (
      period: string,
      input?: DraftImportInput,
      baseVersionId?: string,
    ) =>
      action.run(async (ensureCurrent) => {
        const draft = await mastersApi.createDraft(master.id, {
          expected_revision: master.revision,
          period,
          ...(input && "source" in input ? { source_id: input.source.id } : {}),
          ...(baseVersionId ? { base_version_id: baseVersionId } : {}),
        });
        ensureCurrent();
        setPrepared({ draft, input });
        onCreated();
        if (input) await openPreview(draft, input, ensureCurrent);
        else void navigate(`/masters/${master.id}/drafts/${draft.id}`);
      }),
    retry: () =>
      action.run(async (ensureCurrent) => {
        if (prepared?.input)
          await openPreview(prepared.draft, prepared.input, ensureCurrent);
      }),
  };
}
