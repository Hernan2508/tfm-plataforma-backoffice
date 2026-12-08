import type { Me } from "../../shared/api/accessClient";
import type {
  Draft,
  MasterDetail,
  ImportPreview,
  Version,
  Source,
} from "./model";
export const masterId = "10000000-0000-4000-8000-000000000001";
export const draftId = "20000000-0000-4000-8000-000000000001";
export const importId = "30000000-0000-4000-8000-000000000001";
export const keyId = "40000000-0000-4000-8000-000000000001";
export const textId = "40000000-0000-4000-8000-000000000002";
export const periodId = "40000000-0000-4000-8000-000000000003";
export const actorId = "50000000-0000-4000-8000-000000000001";
const summary = {
  row_count: 1,
  error_count: 0,
  warning_count: 0,
  is_valid: true,
};
export const syntheticDraftBatch = {
  request_id: "70000000-0000-4000-8000-000000000001",
  draft_revision: 2,
  validated_revision: null,
  validation_summary: summary,
  updated_ids: ["row-a"],
  created_ids: [],
};
export const syntheticImportBatch = {
  request_id: "70000000-0000-4000-8000-000000000002",
  revision: 2,
  draft_revision: 1,
  validation_summary: summary,
  can_confirm: false,
  updated_ids: ["row-a"],
  created_ids: [],
};
export const syntheticMaster: MasterDetail = {
  id: masterId,
  scope_id: "scope-a",
  name: "Maestra sintética QA",
  synthetic: true,
  kind: "matriz_unica",
  revision: 1,
  responsible: { id: actorId, display_name: "Responsable sintético" },
  can_view_activity: true,
  responsibles: [{ id: actorId, display_name: "Responsable sintético" }],
  capabilities: [
    "masters.read",
    "masters.edit",
    "masters.import",
    "masters.structure",
    "masters.publish",
    "masters.export",
    "masters.delegate",
  ],
  available_operations: [
    "masters.read",
    "masters.edit",
    "masters.import",
    "masters.structure",
    "masters.publish",
    "masters.export",
    "masters.delegate",
  ],
};
export const syntheticDraft: Draft = {
  id: draftId,
  master_id: masterId,
  period: "2026-10",
  schema_id: "schema-a",
  revision: 1,
  status: "draft",
  created_by: { id: actorId, display_name: "Editor sintético" },
  created_at: "2026-10-14T10:00:00Z",
  updated_by: null,
  updated_at: null,
  source_id: null,
  base_version_id: null,
  validated_revision: null,
  validation_summary: summary,
  schema: {
    id: "schema-a",
    created_at: "2026-10-14T10:00:00Z",
    fields: [
      {
        id: keyId,
        label: "Código",
        source_name: "Codigo",
        type: "string",
        is_key: true,
        retired: false,
      },
      {
        id: textId,
        label: "Descripción",
        source_name: "Descripcion",
        type: "string",
        is_key: false,
        retired: false,
      },
      {
        id: periodId,
        label: "Periodo",
        source_name: "Periodo",
        type: "string",
        is_key: false,
        retired: false,
      },
    ],
  },
};
export const syntheticSource: Source = {
  id: "source-synthetic",
  master_id: masterId,
  name: "original-sintetico.csv",
  period: "2026-10",
  original_period: "202609",
  period_override: "2026-10",
  sha256: "a".repeat(64),
  format: "csv",
  status: "blocked",
  row_count: 2,
  schema_id: syntheticDraft.schema_id,
  diagnostics: [],
  registered_by: null,
  registered_at: null,
};
export const syntheticImport: ImportPreview = {
  id: importId,
  source_id: "source-a",
  revision: 1,
  status: "preview",
  row_count: 2,
  error_count: 1,
  warning_count: 0,
  can_confirm: false,
  draft_id: draftId,
  draft_revision: 1,
  schema_id: "schema-a",
  mode: "replace",
  diagnostics: [
    {
      code: "duplicate_key",
      severity: "error",
      row_ids: ["row-a", "row-b"],
      field_ids: [keyId],
      count: 1,
    },
  ],
  schema: syntheticDraft.schema,
};
export const syntheticVersion: Version = {
  id: "60000000-0000-4000-8000-000000000001",
  master_id: masterId,
  period: "2026-10",
  schema_id: "schema-a",
  version_number: 1,
  source_draft_id: draftId,
  source_revision: 1,
  row_count: 1,
  published_at: "2026-10-14T11:00:00Z",
  published_by: syntheticMaster.responsible!,
  reason: "Prueba sintética",
  validation_summary: summary,
  schema: syntheticDraft.schema,
};
export const syntheticMe: Me = {
  user: {
    id: actorId,
    display_name: "Responsable sintético",
    email: "actor@tfm.test",
    scope_id: "scope-a",
    status: "active",
    created_at: "",
    updated_at: "",
  },
  capabilities: [
    {
      id: "g",
      user_id: actorId,
      capability: "masters.read",
      scope_id: "scope-a",
      resource_id: masterId,
      delegable: false,
      effective_scope: "resource",
      granted_by: actorId,
      granted_at: "",
    },
  ],
  session: {
    idle_expires_at: "2026-12-01T10:00:00Z",
    absolute_expires_at: "2026-12-01T11:00:00Z",
  },
  configuration: {
    sections: ["profile", "security", "own_permissions"],
    contexts: [],
    permission_groups: [
      {
        module: "masters",
        scope_id: "scope-a",
        scope_name: "Área sintética",
        resource_id: masterId,
        resource_name: "Maestra sintética QA",
        effective_scope: "resource",
        capabilities: ["masters.read"],
      },
    ],
  },
};
