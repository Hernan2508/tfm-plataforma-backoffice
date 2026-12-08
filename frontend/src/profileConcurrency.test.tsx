// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./app/App";
import { authApi } from "./features/auth/api";
import { profileApi } from "./features/profile/api";
import { notificationsApi } from "./features/notifications/api";
import { syntheticProfile } from "./features/profile/testFixtures";
import { api, type Me } from "./shared/api/accessClient";
import type { Profile } from "./features/profile/model";
vi.mock("./features/profile/photoCrop", async (load) => ({
  ...(await load<typeof import("./features/profile/photoCrop")>()),
  cropPhoto: vi.fn(
    async () =>
      new File(["normalized"], "foto-perfil.png", { type: "image/png" }),
  ),
}));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  api.clear();
});
it.each([
  ["remove", "data"],
  ["remove", "photo"],
  ["upload", "data"],
  ["upload", "photo"],
] as const)(
  "conserva campos recientes en %s con primera respuesta %s",
  async (operation, first) => {
    history.replaceState(null, "", "/profile");
    vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    vi.stubGlobal(
      "URL",
      class extends URL {
        static createObjectURL = () => "blob:sintetica";
        static revokeObjectURL = () => {};
      },
    );
    const initial = {
      ...syntheticProfile,
      first_name: "Anterior",
      phone: "1234567",
      extension: "42",
      job_title: "Analista",
      last_name: "Sintético",
      photo_url: "/api/v1/users/actor/photo",
      photo_updated_at: "2026-10-13T10:00:00Z",
    };
    const me = {
      user: {
        ...initial,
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
        idle_expires_at: new Date(Date.now() + 60000).toISOString(),
        absolute_expires_at: new Date(Date.now() + 120000).toISOString(),
      },
    } as Me;
    vi.spyOn(authApi, "me").mockResolvedValue(me);
    vi.spyOn(authApi, "activity").mockResolvedValue(undefined);
    vi.spyOn(profileApi, "get").mockResolvedValue(initial);
    vi.spyOn(notificationsApi, "list").mockResolvedValue({
      count: 0,
      unread_count: 0,
      next: null,
      previous: null,
      results: [],
    });
    let dataDone!: (profile: Profile) => void;
    let photoDone!: () => void;
    const update = vi.spyOn(profileApi, "update").mockImplementation(
      () =>
        new Promise((resolve) => {
          dataDone = resolve;
        }),
    );
    vi.spyOn(profileApi, "deletePhoto").mockImplementation(
      () =>
        new Promise((resolve) => {
          photoDone = () => resolve(undefined);
        }),
    );
    vi.spyOn(profileApi, "uploadPhoto").mockImplementation(
      () =>
        new Promise((resolve) => {
          photoDone = () =>
            resolve({ ...initial, photo_updated_at: "2026-10-14T12:00:00Z" });
        }),
    );
    render(<App />);
    await screen.findByRole("button", { name: "Editar mi perfil" });
    async function startPhoto() {
      if (operation === "remove")
        await userEvent.click(
          screen.getByRole("button", { name: "Eliminar foto" }),
        );
      else {
        await userEvent.upload(
          screen.getByLabelText("Elegir foto"),
          new File(["sintética"], "foto.png", { type: "image/png" }),
        );
        await userEvent.click(
          screen.getByRole("button", { name: "Guardar foto" }),
        );
      }
    }
    async function startData() {
      for (const [label, value] of [
        ["Teléfono laboral (opcional)", "+51 123 456 789"],
        ["Anexo (opcional)", "7"],
        ["Cargo (opcional)", "Nuevo cargo"],
        ["Nombres", "Nuevo"],
        ["Edad (opcional)", "35"],
        ["Ciudad (opcional)", "Ciudad sintética"],
      ]) {
        fireEvent.change(screen.getByLabelText(label), { target: { value } });
      }
      await userEvent.click(
        screen.getByRole("button", { name: "Guardar mi perfil" }),
      );
    }
    const updated = {
      ...initial,
      first_name: "Nuevo",
      phone: "+51 123 456 789",
      extension: "7",
      job_title: "Nuevo cargo",
      age: 35,
      city: "Ciudad sintética",
      display_name: "Nuevo Sintético",
      updated_at: "2026-10-14T12:00:00Z",
    };
    await startPhoto();
    await userEvent.click(
      screen.getByRole("button", { name: "Editar mi perfil" }),
    );
    await startData();
    if (first === "data") {
      await act(async () => dataDone(updated));
      await screen.findByText("Nuevo", { selector: "dd" });
      await act(async () => photoDone());
    } else {
      await act(async () => photoDone());
      await act(async () => dataDone(updated));
    }
    expect(screen.getByText("Nuevo", { selector: "dd" })).toBeTruthy();
    await userEvent.click(
      screen.getByRole("button", { name: "Editar mi perfil" }),
    );
    expect((screen.getByLabelText("Nombres") as HTMLInputElement).value).toBe(
      "Nuevo",
    );
    expect(
      screen.queryByRole("button", { name: "Eliminar foto" }) === null,
    ).toBe(operation === "remove");
    expect(update).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledWith({
      first_name: "Nuevo",
      phone: "+51 123 456 789",
      extension: "7",
      job_title: "Nuevo cargo",
      last_name: "Sintético",
      age: 35,
      city: "Ciudad sintética",
    });
  },
);
