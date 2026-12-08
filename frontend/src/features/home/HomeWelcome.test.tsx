// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { HomeWelcome } from "./HomeWelcome";
import type { WorkSummaryState } from "../workspace/public";

afterEach(cleanup);
const data = {
  readable_masters_total: 2,
  drafts: { total: 3, items: [] },
  imports: {
    total: 1,
    items: [
      {
        target: {
          kind: "import",
          master_id: "master-a",
          draft_id: "draft-a",
          import_id: "import-a",
        },
      },
    ],
  },
  recent_versions: { total: 0, items: [] },
};
function show(patch: Partial<WorkSummaryState> = {}, catalogPath?: string) {
  const summary = {
    data,
    busy: false,
    error: "",
    previous: false,
    ...patch,
  } as WorkSummaryState;
  render(
    <MemoryRouter>
      <HomeWelcome
        name="Persona sintética"
        summary={summary}
        catalogPath={catalogPath}
      />
    </MemoryRouter>,
  );
}
it("resume los totales autorizados y usa el destino tipado del pendiente", () => {
  show({}, "/masters");
  expect(
    screen.getByText(
      "Tienes 3 borradores abiertos y 1 importación pendiente en tus accesos actuales.",
    ),
  ).toBeTruthy();
  expect(
    screen
      .getByRole("link", { name: "Continuar mi trabajo" })
      .getAttribute("href"),
  ).toContain("/masters/master-a/drafts/draft-a/imports/import-a");
  expect(
    screen
      .getByRole("link", { name: "Consultar maestras" })
      .getAttribute("href"),
  ).toBe("/masters");
});
it.each([{ busy: true }, { error: "No disponible" }, { previous: true }])(
  "no propone un destino ni totales anteriores mientras el resumen no es vigente: %j",
  (patch) => {
    show(patch);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByText(/Tienes 3 borradores/)).toBeNull();
  },
);
it("distingue cero pendientes de la falta de información", () => {
  show({
    data: {
      ...data,
      drafts: { total: 0, items: [] },
      imports: { total: 0, items: [] },
    },
  });
  expect(
    screen.getByText(
      "No hay borradores ni importaciones pendientes en tus accesos actuales.",
    ),
  ).toBeTruthy();
  expect(screen.queryByRole("link")).toBeNull();
});
