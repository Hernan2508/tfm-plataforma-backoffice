// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrowserRouter, useNavigate } from "react-router";
import { clearLinkToken, useLinkToken } from "./linkToken";

function LinkProbe() {
  const token = useLinkToken();
  const navigate = useNavigate();
  return (
    <>
      <output aria-label="Enlace capturado">
        {token ? "Disponible" : "Ausente"}
      </output>
      <button
        onClick={() =>
          void navigate("#token=synthetic-router", {
            state: { synthetic: true },
          })
        }
      >
        Abrir enlace
      </button>
    </>
  );
}

afterEach(() => {
  cleanup();
  clearLinkToken();
});

it.each(["/invitations/accept", "/password-reset/confirm"])(
  "captura navegación de BrowserRouter en %s conservando su estado",
  async (path) => {
    history.replaceState(null, "", path);
    render(
      <BrowserRouter>
        <LinkProbe />
      </BrowserRouter>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Abrir enlace" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Enlace capturado").textContent).toBe(
        "Disponible",
      ),
    );
    expect(location.hash).toBe("");
    expect(history.state).toMatchObject({ idx: 1, usr: { synthetic: true } });
    expect(typeof history.state.key).toBe("string");
  },
);
