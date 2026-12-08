import type { Batch, Classification, Load } from "./client";

export const syntheticLoad: Load = {
  id: "10000000-0000-4000-8000-000000000001",
  filename: "carga-sintetica.zip",
  created_at: "2026-11-06T02:00:00Z",
  files: 1,
  counts: { recepcionados: 4, pendientes: 4, otros: 0 },
  headers: ["Ticket", "estado", "Quiebre", "requerimiento"],
};
export const syntheticClassification: Classification = {
  load_id: syntheticLoad.id,
  source: {
    master_id: "20000000-0000-4000-8000-000000000001",
    kind: "source",
    id: "30000000-0000-4000-8000-000000000001",
    name: "backs-sinteticos.csv",
    period: "2026-11",
    sha256: "a".repeat(64),
  },
  counts: { com: 4, non_com: 2, unmatched: 1, ambiguous: 1 },
  received_counts: { com: 2, non_com: 1, unmatched: 1, ambiguous: 0 },
  eligible_count: 2,
  can_generate: true,
  reason: null,
  groups: [
    {
      id: "b".repeat(64),
      name: "Back sintético",
      filename: "back-sintetico.csv",
      record_count: 2,
    },
  ],
};
export const syntheticBatch: Batch = {
  id: "40000000-0000-4000-8000-000000000001",
  load_id: syntheticLoad.id,
  filename: syntheticLoad.filename,
  created_at: syntheticLoad.created_at,
  source: syntheticClassification.source!,
  counts: syntheticClassification.counts,
  received_counts: syntheticClassification.received_counts,
  record_count: 2,
  groups: syntheticClassification.groups,
  download_allowed: true,
};
