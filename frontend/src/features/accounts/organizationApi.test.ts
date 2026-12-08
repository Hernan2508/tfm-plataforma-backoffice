import { expect, it, vi } from "vitest";
import { ApiClient } from "../../shared/api/accessClient";
import { createAccountsApi } from "./api";
import {
  organizationManagement,
  organizationPreview,
  organizationUser,
} from "./organizationFixtures";
const json = (value: unknown) =>
  new Response(JSON.stringify(value), {
    headers: { "Content-Type": "application/json" },
  });
it("usa solo endpoints contratados, CSRF y plan/revisión explícitos; archivo nunca usa DELETE", async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(json(organizationManagement))
    .mockResolvedValueOnce(json({ csrf_token: "csrf-sintetico" }))
    .mockResolvedValueOnce(json(organizationPreview))
    .mockResolvedValueOnce(json({ user: organizationUser, revision: 5 }))
    .mockResolvedValueOnce(
      json({ ...organizationUser, archived_at: "2026-10-15T20:00:00Z" }),
    );
  const accounts = createAccountsApi(new ApiClient(fetcher));
  await accounts.accessManagement("target");
  const proposal = {
    expected_revision: 4,
    area_id: "area-a",
    role: "viewer" as const,
    permissions: [],
    reason: "Prueba sintética",
  };
  await accounts.previewAccess("target", proposal);
  await accounts.confirmAccess("target", {
    ...proposal,
    plan_hash: "plan-sintetico",
  });
  await accounts.archive("target", {
    expected_revision: 5,
    reason: "Archivo sintético",
  });
  expect(fetcher.mock.calls.map((call) => call[0])).toEqual([
    "/api/v1/users/target/access-management",
    "/api/v1/auth/csrf",
    "/api/v1/users/target/access-management/preview",
    "/api/v1/users/target/access-management/confirm",
    "/api/v1/users/target/archive",
  ]);
  expect(JSON.parse(String(fetcher.mock.calls[3][1]?.body))).toEqual({
    ...proposal,
    plan_hash: "plan-sintetico",
  });
  expect(JSON.parse(String(fetcher.mock.calls[4][1]?.body))).toEqual({
    expected_revision: 5,
    reason: "Archivo sintético",
  });
  expect(fetcher.mock.calls[4][1]).toMatchObject({
    method: "POST",
    credentials: "same-origin",
    headers: { "X-CSRFToken": "csrf-sintetico" },
  });
});
it("permisos, archivo y asignación usan payloads cerrados sin razón inventada ni área/rol implícitos", async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(json({ csrf_token: "csrf-sintetico" }))
    .mockResolvedValue(json({}));
  const accounts = createAccountsApi(new ApiClient(fetcher));
  await accounts.previewAccess("target", {
    mode: "permissions",
    expected_revision: 8,
    permissions: [],
  });
  await accounts.archive("target", { expected_revision: 8 });
  await accounts.teamAssignment("target");
  await accounts.updateTeamAssignment("target", {
    expected_revision: 8,
    supervisor_id: null,
  });
  expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body))).toEqual({
    mode: "permissions",
    expected_revision: 8,
    permissions: [],
  });
  expect(JSON.parse(String(fetcher.mock.calls[2][1]?.body))).toEqual({
    expected_revision: 8,
  });
  expect(fetcher.mock.calls[3][0]).toBe("/api/v1/users/target/team-assignment");
  expect(JSON.parse(String(fetcher.mock.calls[4][1]?.body))).toEqual({
    expected_revision: 8,
    supervisor_id: null,
  });
});
