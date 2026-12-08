// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ProfileEditor } from "./ProfileEditor";
import { profileApi } from "./api";
import { syntheticProfile } from "./testFixtures";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const complete = {
  ...syntheticProfile,
  first_name: "Ana",
  last_name: "Sintética",
  phone: "1234567",
  extension: "42",
  job_title: "Analista",
};
it("edita todos los datos en un modal y envía un único PATCH coherente sin correo", async () => {
  const update = vi.spyOn(profileApi, "update").mockResolvedValue(complete);
  const saved = vi.fn().mockResolvedValue(undefined);
  render(<ProfileEditor profile={syntheticProfile} onSaved={saved} />);
  expect(screen.queryByRole("textbox")).toBeNull();
  await userEvent.click(
    screen.getByRole("button", { name: "Editar mi perfil" }),
  );
  const modal = screen.getByRole("dialog", { name: "Editar mi perfil" });
  expect(
    (
      within(modal).getByRole("button", {
        name: "Guardar mi perfil",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  for (const [label, value] of [
    ["Nombres", " Ana "],
    ["Apellidos", " Ruiz "],
    ["Edad (opcional)", "0"],
    ["Ciudad (opcional)", " Lima "],
    ["Teléfono laboral (opcional)", "+51 123 456 789"],
    ["Anexo (opcional)", " 42 "],
    ["Cargo (opcional)", " Analista "],
  ])
    await userEvent.type(within(modal).getByLabelText(label), value);
  expect(within(modal).queryByRole("textbox", { name: "Correo" })).toBeNull();
  await userEvent.click(
    within(modal).getByRole("button", { name: "Guardar mi perfil" }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(update).toHaveBeenCalledOnce();
  expect(update).toHaveBeenCalledWith({
    first_name: "Ana",
    last_name: "Ruiz",
    age: 0,
    city: "Lima",
    phone: "+51 123 456 789",
    extension: "42",
    job_title: "Analista",
  });
  expect(saved).toHaveBeenCalledWith(complete);
});
it("dirty se limpia al reponer valores y cancelar o Escape permiten conservar o descartar sin escribir", async () => {
  const update = vi.spyOn(profileApi, "update");
  render(<ProfileEditor profile={complete} onSaved={vi.fn()} />);
  const trigger = screen.getByRole("button", { name: "Editar mi perfil" });
  await userEvent.click(trigger);
  const phone = screen.getByLabelText("Teléfono laboral (opcional)");
  await userEvent.clear(phone);
  await userEvent.type(phone, "1234567");
  expect(
    (
      screen.getByRole("button", {
        name: "Guardar mi perfil",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  await userEvent.click(trigger);
  await userEvent.type(screen.getByLabelText("Cargo (opcional)"), " pendiente");
  await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));
  expect(screen.getByRole("alert").textContent).toMatch(/sin guardar/);
  await userEvent.click(
    screen.getByRole("button", { name: "Seguir editando" }),
  );
  expect(
    (screen.getByLabelText("Cargo (opcional)") as HTMLInputElement).value,
  ).toBe("Analista pendiente");
  await userEvent.keyboard("{Escape}");
  await userEvent.click(
    screen.getByRole("button", { name: "Descartar cambios" }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await userEvent.click(trigger);
  expect(
    (screen.getByLabelText("Cargo (opcional)") as HTMLInputElement).value,
  ).toBe("Analista");
  expect(update).not.toHaveBeenCalled();
});
it("valida nombres juntos, edad y teléfono y permite retirar todos los opcionales", async () => {
  const update = vi.spyOn(profileApi, "update").mockResolvedValue(complete);
  render(
    <ProfileEditor
      profile={complete}
      onSaved={vi.fn().mockResolvedValue(undefined)}
    />,
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Editar mi perfil" }),
  );
  await userEvent.clear(screen.getByLabelText("Apellidos"));
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar mi perfil" }),
  );
  expect(screen.getByLabelText("Apellidos").getAttribute("aria-invalid")).toBe(
    "true",
  );
  await userEvent.type(screen.getByLabelText("Apellidos"), "Ruiz");
  await userEvent.type(screen.getByLabelText("Edad (opcional)"), "121");
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar mi perfil" }),
  );
  await screen.findByText("Revisa la edad.");
  await userEvent.clear(screen.getByLabelText("Edad (opcional)"));
  await userEvent.clear(screen.getByLabelText("Teléfono laboral (opcional)"));
  await userEvent.type(
    screen.getByLabelText("Teléfono laboral (opcional)"),
    "12",
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar mi perfil" }),
  );
  await screen.findByText("Revisa el teléfono laboral.");
  expect(update).not.toHaveBeenCalled();
  for (const label of [
    "Ciudad (opcional)",
    "Teléfono laboral (opcional)",
    "Anexo (opcional)",
    "Cargo (opcional)",
  ])
    await userEvent.clear(screen.getByLabelText(label));
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar mi perfil" }),
  );
  expect(update).toHaveBeenCalledWith({
    first_name: "Ana",
    last_name: "Ruiz",
    age: null,
    city: null,
    phone: null,
    extension: null,
    job_title: null,
  });
});
it("bloquea cierre, Escape y duplicados mientras guarda", async () => {
  let resolve!: (value: typeof complete) => void;
  const update = vi.spyOn(profileApi, "update").mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  render(
    <ProfileEditor
      profile={complete}
      onSaved={vi.fn().mockResolvedValue(undefined)}
    />,
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Editar mi perfil" }),
  );
  await userEvent.type(screen.getByLabelText("Cargo (opcional)"), " nuevo");
  await userEvent.click(
    screen.getByRole("button", { name: "Guardar mi perfil" }),
  );
  expect(
    (screen.getByRole("button", { name: "Cancelar" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(
    (
      screen.getByRole("button", {
        name: "Cerrar edición de perfil",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  await userEvent.keyboard("{Escape}");
  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(update).toHaveBeenCalledOnce();
  await act(async () => resolve(complete));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});
