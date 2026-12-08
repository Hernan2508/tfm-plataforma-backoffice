import type { ReactNode } from "react";
// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  render as renderBase,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ProfilePhoto } from "./ProfilePhoto";
import { profileApi } from "./api";
import { api } from "../../shared/api/accessClient";
import { syntheticProfile } from "./testFixtures";
vi.mock("./photoCrop", async (load) => ({
  ...(await load<typeof import("./photoCrop")>()),
  cropPhoto: vi.fn(
    async () =>
      new File(["normalized"], "foto-perfil.png", { type: "image/png" }),
  ),
}));
const render = (ui: ReactNode) => renderBase(ui);
const create = vi.fn<(value: Blob | MediaSource) => string>();
const revoke = vi.fn<(value: string) => void>();
beforeEach(() => {
  create
    .mockReset()
    .mockReturnValueOnce("blob:primera")
    .mockReturnValue("blob:segunda");
  revoke.mockReset();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    },
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  api.clear();
});
const photo = () =>
  new File(
    ["fixture de interfaz; el servidor valida bytes reales"],
    "sintetica.png",
    { type: "image/png" },
  );
it("muestra la foto actual y permite eliminarla sin perder los datos personales", async () => {
  const remove = vi
    .spyOn(profileApi, "deletePhoto")
    .mockResolvedValue(undefined);
  const saved = vi.fn().mockResolvedValue(undefined);
  const profile = {
    ...syntheticProfile,
    age: 30,
    city: "Ciudad sintética",
    photo_url: "/api/v1/users/actor/photo",
  };
  const { container } = render(
    <ProfilePhoto profile={profile} onSaved={saved} />,
  );
  expect(screen.getByText("Foto de perfil actual")).toBeTruthy();
  expect(
    container.querySelector(".profile-photo-current img")?.getAttribute("src"),
  ).toContain("/api/v1/users/actor/photo");
  await userEvent.click(screen.getByRole("button", { name: "Eliminar foto" }));
  await waitFor(() =>
    expect(saved).toHaveBeenCalledWith(
      { ...profile, photo_url: null, photo_updated_at: null },
      "photoRemoved",
    ),
  );
  expect(remove).toHaveBeenCalledOnce();
});
it("previsualiza y revoca al reemplazar, cancelar y desmontar sin subir automáticamente", async () => {
  const upload = vi.spyOn(profileApi, "uploadPhoto");
  const { unmount } = render(
    <ProfilePhoto profile={syntheticProfile} onSaved={vi.fn()} />,
  );
  await userEvent.upload(screen.getByLabelText("Elegir foto"), photo());
  await screen.findByAltText(/Vista previa/);
  expect(screen.getByText("sintetica.png")).toBeTruthy();
  await userEvent.upload(screen.getByLabelText("Elegir foto"), photo());
  await waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:primera"));
  await userEvent.click(
    screen.getByRole("button", { name: "Cancelar selección" }),
  );
  expect(screen.queryByAltText(/Vista previa/)).toBeNull();
  expect(upload).not.toHaveBeenCalled();
  await userEvent.upload(screen.getByLabelText("Elegir foto"), photo());
  unmount();
  expect(revoke).toHaveBeenCalledWith("blob:segunda");
});
it("un guardado exitoso con recarga fallida no invita a repetir la subida", async () => {
  const upload = vi.spyOn(profileApi, "uploadPhoto").mockResolvedValue({
    ...syntheticProfile,
    photo_url: "/api/v1/users/actor/photo",
  });
  render(
    <ProfilePhoto
      profile={syntheticProfile}
      onSaved={vi.fn().mockRejectedValue(new Error("recarga"))}
    />,
  );
  await userEvent.upload(screen.getByLabelText("Elegir foto"), photo());
  await userEvent.click(screen.getByRole("button", { name: "Guardar foto" }));
  await screen.findByText(/La foto se guardó, pero/);
  expect(upload).toHaveBeenCalledOnce();
  expect(
    screen
      .getByRole("button", { name: "Guardar foto" })
      .hasAttribute("disabled"),
  ).toBe(true);
});
it("bloquea tamaños excesivos y descarta respuestas de una sesión retirada", async () => {
  const upload = vi.spyOn(profileApi, "uploadPhoto");
  const onSaved = vi.fn();
  const { unmount } = render(
    <ProfilePhoto profile={syntheticProfile} onSaved={onSaved} />,
  );
  await userEvent.upload(
    screen.getByLabelText("Elegir foto"),
    new File([new Uint8Array(2 * 1024 * 1024 + 1)], "grande.png", {
      type: "image/png",
    }),
  );
  await userEvent.click(screen.getByRole("button", { name: "Guardar foto" }));
  await screen.findByText(/Elige una foto JPG/);
  expect(upload).not.toHaveBeenCalled();
  let resolve!: (value: typeof syntheticProfile) => void;
  upload.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  await userEvent.upload(screen.getByLabelText("Elegir foto"), photo());
  await userEvent.click(screen.getByRole("button", { name: "Guardar foto" }));
  api.clear();
  unmount();
  await act(async () => resolve(syntheticProfile));
  expect(onSaved).not.toHaveBeenCalled();
});
