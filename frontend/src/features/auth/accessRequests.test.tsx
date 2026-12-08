// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { api, ApiError } from "../../shared/api/accessClient";
import { PublicAccessRequest } from "./PublicAccessRequest";
import { AccessRequestConfirmationPage } from "./AccessRequestConfirmationPage";
import { publicAccessRequestsApi } from "./accessRequestsApi";
import { authApi } from "./api";
import { captureLinkToken, clearLinkToken, getLinkToken } from "./linkToken";
beforeEach(() => {
  vi.spyOn(publicAccessRequestsApi, "options").mockResolvedValue({
    areas: [{ code: "COM", name: "Comercial" }],
  });
});
afterEach(() => {
  cleanup();
  clearLinkToken();
  api.clear();
  vi.restoreAllMocks();
  window.history.replaceState({}, "", "/");
  localStorage.clear();
  sessionStorage.clear();
});
async function fill() {
  await userEvent.type(
    await screen.findByRole("textbox", { name: "Nombres" }),
    "Ana",
  );
  await userEvent.type(
    screen.getByRole("textbox", { name: "Apellidos" }),
    "Ruiz",
  );
  await userEvent.type(
    screen.getByRole("textbox", { name: "Correo electrónico" }),
    "ana@tfm.test",
  );
  await userEvent.type(
    screen.getByRole("textbox", { name: "¿Para qué necesitas acceso?" }),
    "Consultar reportes",
  );
}
it("usa sólo áreas públicas configuradas, exige selección y envía recepción genérica sin cuenta ni contraseña", async () => {
  const submit = vi
    .spyOn(publicAccessRequestsApi, "submit")
    .mockResolvedValue({ status: "accepted" });
  render(
    <MemoryRouter>
      <PublicAccessRequest />
    </MemoryRouter>,
  );
  await fill();
  expect(screen.queryByLabelText(/contraseña/i)).toBeNull();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.queryByRole("checkbox", { name: /STC/ })).toBeNull();
  await userEvent.click(
    screen.getByRole("button", { name: "Solicitar acceso" }),
  );
  expect(submit).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole("checkbox", { name: "COM · Comercial" }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Solicitar acceso" }),
  );
  await screen.findByText(
    "Solicitud recibida. Si corresponde, recibirás un enlace para confirmar tu correo.",
  );
  expect(submit.mock.calls[0][0]).toEqual({
    request_id: expect.any(String),
    first_name: "Ana",
    last_name: "Ruiz",
    email: "ana@tfm.test",
    area_codes: ["COM"],
    reason: "Consultar reportes",
  });
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(0);
});
it("un resultado incierto conserva datos y request_id para reintento explícito", async () => {
  const submit = vi
    .spyOn(publicAccessRequestsApi, "submit")
    .mockRejectedValueOnce(new ApiError(503, "service_unavailable"))
    .mockResolvedValue({ status: "accepted" });
  render(
    <MemoryRouter>
      <PublicAccessRequest />
    </MemoryRouter>,
  );
  await fill();
  await userEvent.click(
    screen.getByRole("checkbox", { name: "COM · Comercial" }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Solicitar acceso" }),
  );
  await screen.findByText(
    "El servicio no está disponible. Inténtalo más tarde.",
  );
  expect(submit).toHaveBeenCalledTimes(1);
  await userEvent.click(
    screen.getByRole("button", { name: "Solicitar acceso" }),
  );
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
  expect(submit.mock.calls[1][0]).toEqual(submit.mock.calls[0][0]);
});
it("opciones no disponibles fallan cerradas y no inventan áreas", async () => {
  vi.mocked(publicAccessRequestsApi.options).mockRejectedValue(
    new ApiError(503, "service_unavailable"),
  );
  const submit = vi.spyOn(publicAccessRequestsApi, "submit");
  render(
    <MemoryRouter>
      <PublicAccessRequest />
    </MemoryRouter>,
  );
  await screen.findByRole("button", { name: "Reintentar áreas" });
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(
    screen
      .getByRole("button", { name: "Solicitar acceso" })
      .matches(":disabled"),
  ).toBe(true);
  expect(submit).not.toHaveBeenCalled();
});
function confirmation() {
  window.history.replaceState(
    {},
    "",
    `/access-requests/confirm#token=${"t".repeat(40)}`,
  );
  captureLinkToken();
  return render(
    <MemoryRouter initialEntries={["/access-requests/confirm"]}>
      <AccessRequestConfirmationPage />
    </MemoryRouter>,
  );
}
it("abrir el enlace retira el fragmento sin consumirlo y sólo el botón confirma, sin login ni activación", async () => {
  const confirm = vi
    .spyOn(publicAccessRequestsApi, "confirm")
    .mockResolvedValue(undefined);
  const login = vi.spyOn(authApi, "login");
  const activate = vi.spyOn(authApi, "inviteAccept");
  confirmation();
  expect(window.location.hash).toBe("");
  expect(getLinkToken()).toBe("t".repeat(40));
  expect(confirm).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole("button", { name: "Confirmar correo" }),
  );
  await screen.findByText(
    "Correo confirmado. Un administrador revisará tu solicitud.",
  );
  expect(confirm).toHaveBeenCalledWith({ token: "t".repeat(40) });
  expect(getLinkToken()).toBe("");
  expect(login).not.toHaveBeenCalled();
  expect(activate).not.toHaveBeenCalled();
});
it("enlace inválido permite reenvío genérico y una nueva solicitud sin revelar estado", async () => {
  vi.spyOn(publicAccessRequestsApi, "confirm").mockRejectedValue(
    new ApiError(400, "invalid_link"),
  );
  const resend = vi
    .spyOn(publicAccessRequestsApi, "resend")
    .mockResolvedValue({ status: "accepted" });
  confirmation();
  await userEvent.click(
    screen.getByRole("button", { name: "Confirmar correo" }),
  );
  const link = await screen.findByRole("link", {
    name: "Enviar una nueva solicitud",
  });
  expect(link.getAttribute("href")).toBe("/create-access");
  await userEvent.type(
    screen.getByRole("textbox", { name: "Correo electrónico" }),
    "ana@tfm.test",
  );
  expect(resend).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole("button", { name: "Reenviar confirmación" }),
  );
  await screen.findByText(
    "Si corresponde, recibirás otro enlace de confirmación.",
  );
  expect(resend).toHaveBeenCalledWith({ email: "ana@tfm.test" });
});
it("rechaza nombres combinados excesivos antes de enviar", async () => {
  const submit = vi.spyOn(publicAccessRequestsApi, "submit");
  render(
    <MemoryRouter>
      <PublicAccessRequest />
    </MemoryRouter>,
  );
  await fill();
  await userEvent.clear(screen.getByRole("textbox", { name: "Nombres" }));
  await userEvent.type(
    screen.getByRole("textbox", { name: "Nombres" }),
    "A".repeat(150),
  );
  await userEvent.click(
    screen.getByRole("checkbox", { name: "COM · Comercial" }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Solicitar acceso" }),
  );
  await screen.findByText(
    "El nombre completo debe tener hasta 150 caracteres.",
  );
  expect(submit).not.toHaveBeenCalled();
});
