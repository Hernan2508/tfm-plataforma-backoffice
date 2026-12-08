import { useRef, useState } from "react";
import type { components } from "../../contract";
import { ApiError } from "../../shared/api/accessClient";
import type { TransferProgress } from "../../shared/api/transfer";
import { mastersApi } from "./api";
import type { MasterDetail } from "./model";
import { useMasterAction } from "./useMasterAction";

export type CsvSourceRegistration =
  components["schemas"]["MasterCsvSourceRegistrationRegistered"];

type Attempt = {
  file: File;
  period: string;
  requestId: string;
  revision: number;
  body: FormData;
};

export function useCsvSourceRegistration(
  master: MasterDetail,
  context: string,
  onRegistered: (result: CsvSourceRegistration) => void,
) {
  const [result, setResult] =
    useState<components["schemas"]["MasterCsvSourceRegistrationPending"]>();
  const [recovery, setRecovery] = useState<"retry" | "blocked">();
  const [progress, setProgress] = useState<TransferProgress>();
  const [showError, setShowError] = useState(false);
  const attempt = useRef<Attempt | undefined>(undefined);
  const action = useMasterAction(context);

  const register = (current: Attempt) =>
    action.run(async (ensureCurrent) => {
      setShowError(true);
      setProgress({ phase: "preparing", loaded: 0, total: null });
      try {
        const next = await mastersApi.registerCsvSource(
          master.id,
          current.body,
          setProgress,
          action.signal,
        );
        ensureCurrent();
        setRecovery(undefined);
        if (next.status === "registered") {
          onRegistered(next);
        } else {
          setResult(next);
        }
      } catch (error) {
        ensureCurrent();
        if (error instanceof ApiError) {
          if (error.transport || error.status >= 500) {
            setRecovery("retry");
            return;
          }
          if ([401, 403, 404, 409].includes(error.status)) {
            setRecovery("blocked");
          }
          if (error.serverMessage && [400, 409].includes(error.status)) {
            throw new Error(error.serverMessage);
          }
        }
        throw error;
      } finally {
        setProgress(undefined);
      }
    });

  return {
    result,
    recovery,
    progress,
    busy: action.busy,
    error: showError ? action.error : "",
    changeSelection: () => {
      if (recovery) return;
      attempt.current = undefined;
      setResult(undefined);
      setShowError(false);
    },
    upload: (period: string, file: File, acknowledgeWarnings = false) => {
      if (recovery) return;
      const current = attempt.current;
      const sameSelection =
        current?.file === file && current.period === period
          ? current
          : undefined;
      if (
        acknowledgeWarnings &&
        (!sameSelection || result?.status !== "review_required")
      )
        return;
      if (sameSelection && !acknowledgeWarnings) return register(sameSelection);
      const requestId = sameSelection?.requestId ?? crypto.randomUUID();
      const revision = sameSelection?.revision ?? master.revision;
      const body = new FormData();
      body.set("expected_revision", String(revision));
      body.set("period", period);
      body.set("request_id", requestId);
      body.set("file", file);
      if (acknowledgeWarnings) body.set("acknowledge_warnings", "true");
      const next = { file, period, requestId, revision, body };
      attempt.current = next;
      return register(next);
    },
    retry: () => {
      if (recovery === "retry" && attempt.current)
        return register(attempt.current);
    },
  };
}
