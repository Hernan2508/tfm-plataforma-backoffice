// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { MasterVersionsTable } from "./MasterVersionsTable";
import {
  syntheticMaster,
  syntheticDraft,
  syntheticVersion,
  syntheticSource,
} from "./testFixtures";
import { api } from "../../shared/api/accessClient";
const periods = {
  results: [
    {
      year: 2026,
      periods: [
        {
          period: "2026-10",
          drafts: [
            {
              ...syntheticDraft,
              updated_at: "2026-10-18T10:00:00Z",
              updated_by: {
                id: "editor-synthetic",
                display_name: "Editor de modificación",
              },
            },
          ],
          versions: [{ ...syntheticVersion, source_draft_id: "another-draft" }],
          sources: [syntheticSource],
        },
      ],
    },
  ],
};
function table(allowed = true, context = "synthetic") {
  return (
    <MemoryRouter>
      <MasterVersionsTable
        master={{ ...syntheticMaster, can_view_activity: allowed }}
        periods={periods}
        context={context}
        onRevision={vi.fn()}
        onImportSource={vi.fn()}
      />
    </MemoryRouter>
  );
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("abre la actividad de cada tipo de archivo desde su fila sin consultar eventos", async () => {
  const request = vi.spyOn(api, "request");
  render(table());
  const buttons = screen.getAllByRole("button", { name: "Actividad" });
  expect(buttons).toHaveLength(3);
  for (const button of buttons) {
    const row = button.closest("tr")!;
    const name = row.children[1].textContent;
    await userEvent.click(button);
    const dialog = screen.getByRole("dialog", {
      name: "Actividad del archivo",
    });
    expect(within(dialog).getByText(name!)).toBeTruthy();
    expect(within(dialog).queryByText("Invalid Date")).toBeNull();
    if (within(row).queryByText("Fuente registrada")) {
      expect(within(dialog).getByText("Registro en plataforma")).toBeTruthy();
      expect(within(dialog).getAllByText("No registrado")).toHaveLength(2);
      expect(within(dialog).getByText(/Original conservado/)).toBeTruthy();
      expect(within(dialog).queryByText("Última modificación")).toBeNull();
    } else if (within(row).queryByText("Publicado")) {
      expect(
        within(dialog).getByText("Publicación de la versión"),
      ).toBeTruthy();
      expect(
        within(dialog).getByText(/Versión publicada de solo lectura/),
      ).toBeTruthy();
      expect(within(dialog).queryByText("Última modificación")).toBeNull();
    } else {
      expect(within(dialog).getByText("Creación del borrador")).toBeTruthy();
      expect(within(dialog).getByText("Última modificación")).toBeTruthy();
      expect(
        within(dialog).getByText(syntheticDraft.created_by!.display_name),
      ).toBeTruthy();
      expect(
        within(dialog).getAllByText("Editor de modificación").length,
      ).toBeGreaterThan(0);
    }
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Cerrar" }),
    );
    expect(document.activeElement).toBe(button);
  }
  expect(request).not.toHaveBeenCalled();
});
it("la señal del servidor controla las tres filas y retira el modal al cambiar permisos o contexto", async () => {
  const view = render(table(false));
  expect(screen.queryByRole("button", { name: "Actividad" })).toBeNull();
  view.rerender(table());
  await userEvent.click(
    screen.getAllByRole("button", { name: "Actividad" })[0],
  );
  expect(screen.getByRole("dialog")).toBeTruthy();
  view.rerender(table(false));
  expect(screen.queryByRole("dialog")).toBeNull();
  view.rerender(table(true, "another-context"));
  expect(screen.queryByRole("dialog")).toBeNull();
});
