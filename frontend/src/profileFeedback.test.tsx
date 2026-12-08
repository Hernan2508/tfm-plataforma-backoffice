// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./app/App";
import { authApi } from "./features/auth/api";
import { profileApi } from "./features/profile/api";
import { notificationsApi } from "./features/notifications/api";
import { syntheticProfile } from "./features/profile/testFixtures";
import { api, ApiError, type Me } from "./shared/api/accessClient";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
it("datos guardados con refresh fallido producen un solo aviso de warning y no repiten PATCH", async () => {
  history.replaceState(null, "", "/profile");
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const me: Me = {
    user: {
      id: syntheticProfile.id,
      display_name: syntheticProfile.display_name,
      email: syntheticProfile.email,
      scope_id: "a",
      status: "active",
      created_at: "",
      updated_at: "",
    },
    capabilities: [],
    configuration: {
      sections: ["profile", "security", "own_permissions"],
      contexts: [],
      permission_groups: [],
    },
    session: {
      idle_expires_at: new Date(Date.now() + 60_000).toISOString(),
      absolute_expires_at: new Date(Date.now() + 120_000).toISOString(),
    },
  };
  let saved = false;
  vi.spyOn(authApi, "me").mockImplementation(async () => {
    if (saved) throw new ApiError(503, "service_unavailable");
    return me;
  });
  vi.spyOn(authApi, "activity").mockResolvedValue(undefined);
  vi.spyOn(profileApi, "get").mockResolvedValue(syntheticProfile);
  vi.spyOn(notificationsApi, "list").mockResolvedValue({
    count: 0,
    unread_count: 0,
    next: null,
    previous: null,
    results: [],
  });
  const update = vi.spyOn(profileApi, "update").mockImplementation(async () => {
    saved = true;
    return {
      ...syntheticProfile,
      first_name: "Ana",
      last_name: "Ruiz",
      display_name: "Ana Ruiz",
      updated_at: "2026-10-14T15:00:00Z",
    };
  });
  render(<App />);
  await userEvent.click(
    await screen.findByRole("button", { name: "Editar mi perfil" }),
  );
  await userEvent.type(screen.getByLabelText("Nombres"), "Ana");
  await userEvent.type(screen.getByLabelText("Apellidos"), "Ruiz");
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar mi perfil" }),
  );
  await screen.findByText(/Los datos se guardaron, pero/);
  expect(document.querySelectorAll(".toast")).toHaveLength(0);
  expect(
    screen
      .getByText(/Los datos se guardaron, pero/)
      .closest(".profile-feedback"),
  ).toBeTruthy();
  expect(update).toHaveBeenCalledOnce();
  await screen.findByText("Ana", { selector: "dd" });
});
