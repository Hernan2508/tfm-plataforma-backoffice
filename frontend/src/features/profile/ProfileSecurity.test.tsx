// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ProfileSecurity } from "./ProfileSecurity";
import { profileApi } from "./api";
import type { Me } from "../../shared/api/accessClient";
const me: Me = {
  user: {
    id: "actor",
    display_name: "Persona sintética",
    email: "actor@tfm.test",
    scope_id: "a",
    status: "active",
    created_at: "",
    updated_at: "",
  },
  session: {
    idle_expires_at: "2099-10-18T11:00:00Z",
    absolute_expires_at: "2099-10-19T12:00:00Z",
  },
  capabilities: [],
  configuration: {
    sections: ["profile", "security", "own_permissions"],
    contexts: [],
    permission_groups: [],
  },
};
vi.mock("../auth/public", async (load) => ({
  ...(await load<typeof import("../auth/public")>()),
  useAuthenticatedSession: () => ({ me, clearSession: vi.fn() }),
}));
vi.mock("../notifications/public", () => ({
  useProfileNotifications: () => ({
    refreshAfterOperation: vi.fn().mockResolvedValue(undefined),
  }),
}));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("mantiene contraseña, sesiones e historial separados sin tarjetas repetidas de vigencia o cierre total", async () => {
  vi.spyOn(profileApi, "sessions").mockResolvedValue({
    count: 1,
    next: null,
    previous: null,
    results: [
      {
        id: "own-session",
        alias: "Mi equipo",
        is_current: true,
        started_at: "2026-10-18T12:00:00Z",
        activity_at: "2026-10-18T12:00:00Z",
        expires_at: "2099-10-18T12:00:00Z",
        revoked_at: null,
        remember_me: false,
        browser_family: null,
        os_family: null,
        device_type: null,
        ip_address: null,
        approximate_location: null,
      },
    ],
  });
  vi.spyOn(profileApi, "securityEvents").mockResolvedValue({
    count: 0,
    next: null,
    previous: null,
    results: [],
  });
  render(<ProfileSecurity />);
  await screen.findByText("Límite por inactividad");
  expect(
    screen.getByRole("heading", { name: "Seguridad de acceso" }),
  ).toBeTruthy();
  expect(
    screen.getByRole("heading", { name: "Sesiones activas" }),
  ).toBeTruthy();
  expect(
    screen.getByRole("heading", { name: "Mi historial de seguridad" }),
  ).toBeTruthy();
  expect(
    screen.queryByRole("heading", { name: "Vigencia de esta sesión" }),
  ).toBeNull();
  expect(
    screen.queryByRole("heading", { name: "Cerrar todas mis sesiones" }),
  ).toBeNull();
  expect(screen.getAllByText("Límite absoluto")).toHaveLength(1);
});
