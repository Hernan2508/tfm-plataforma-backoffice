// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { HomePage } from "../../features/home/HomePage";
import {
  WorkSummaryProvider,
  useWorkSummaryState,
  MyWorkSummary,
} from "../../features/workspace/public";
import {
  workSummaryApi,
  type MasterHomeSummary,
} from "../../features/workspace/WorkSummary";
import { syntheticMe } from "../../features/masters/testFixtures";
import { api, ApiError } from "../../shared/api/accessClient";
const empty: MasterHomeSummary = {
  readable_masters_total: 0,
  drafts: { total: 0, items: [] },
  imports: { total: 0, items: [] },
  recent_versions: { total: 0, items: [] },
};
const summary: MasterHomeSummary = {
  readable_masters_total: 12,
  drafts: {
    total: 8,
    items: [
      {
        id: "draft-a",
        master_id: "master-a",
        master_name: "Maestra de trabajo sintética",
        period: "2026-10",
        revision: 3,
        validated_revision: 2,
        validation_summary: {
          row_count: 20,
          error_count: 0,
          warning_count: 0,
          is_valid: true,
        },
        created_at: null,
        updated_at: null,
        relationship: "responsible",
        target: { kind: "draft", master_id: "master-a", draft_id: "draft-a" },
      },
    ],
  },
  imports: {
    total: 7,
    items: [
      {
        id: "import-a",
        master_id: "master-a",
        master_name: "Importación sintética",
        period: "2026-10",
        draft_id: "draft-a",
        revision: 1,
        draft_revision: 1,
        is_stale: true,
        validation_summary: {
          row_count: 2,
          error_count: 0,
          warning_count: 0,
          is_valid: true,
        },
        created_at: "2026-10-18T00:00:00Z",
        target: {
          kind: "import",
          master_id: "master-a",
          draft_id: "draft-a",
          import_id: "import-a",
        },
      },
    ],
  },
  recent_versions: {
    total: 10,
    items: [
      {
        id: "version-a",
        master_id: "master-a",
        master_name: "Publicación sintética",
        period: "2026-10",
        version_number: 2,
        published_at: "2026-10-18T00:00:00Z",
        target: {
          kind: "version",
          master_id: "master-a",
          version_id: "version-a",
        },
      },
    ],
  },
};
function Body({ work = true }: { work?: boolean }) {
  const state = useWorkSummaryState();
  return (
    <>
      <HomePage me={syntheticMe} sections={[]} summary={state} />
      {work && <MyWorkSummary onNavigate={vi.fn()} />}
    </>
  );
}
function Root({
  context = "session-one",
  work = true,
}: {
  context?: string;
  work?: boolean;
}) {
  return (
    <MemoryRouter>
      <WorkSummaryProvider context={context}>
        <Body work={work} />
      </WorkSummaryProvider>
    </MemoryRouter>
  );
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  api.clear();
});
it("comparte una lectura sin N+1, muestra totales globales, revisiones y enlaces tipados", async () => {
  const load = vi.spyOn(workSummaryApi, "get").mockResolvedValue(summary);
  render(<Root />);
  await within(screen.getByLabelText("Mi trabajo")).findByText(
    "Maestra de trabajo sintética",
  );
  expect(load).toHaveBeenCalledOnce();
  expect(screen.getByText("12")).toBeTruthy();
  expect(screen.getByText("8")).toBeTruthy();
  expect(screen.getByText(/En preparación/)).toBeTruthy();
  expect(screen.getByText(/Revisión desactualizada/)).toBeTruthy();
  expect(
    screen
      .getByRole("link", { name: /Publicación sintética/ })
      .getAttribute("href"),
  ).toBe("/masters/master-a/versions/version-a/view");
  expect(
    within(screen.getByLabelText("Mi trabajo"))
      .getByRole("link", { name: /Importación sintética/ })
      .getAttribute("href"),
  ).toBe("/masters/master-a/drafts/draft-a/imports/import-a");
  expect(screen.queryByText(/Auditoría/)).toBeNull();
  expect(localStorage.length).toBe(0);
});
it("abrir Mi trabajo revalida tras el límite breve sin duplicar una actualización en vuelo", async () => {
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  let resolve: (value: MasterHomeSummary) => void = () => {};
  const load = vi
    .spyOn(workSummaryApi, "get")
    .mockResolvedValueOnce(summary)
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
  const { rerender } = render(<Root work={false} />);
  await screen.findByText("12");
  now += 3000;
  rerender(<Root work />);
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  expect(screen.getByText("12")).toBeTruthy();
  expect(screen.getByText("Actualizando resumen…")).toBeTruthy();
  expect(
    screen
      .getByRole("button", { name: "Actualizar mi trabajo" })
      .matches(":disabled"),
  ).toBe(true);
  resolve({ ...summary, readable_masters_total: 13 });
  await screen.findByText("13");
  expect(load).toHaveBeenCalledTimes(2);
});
it("403 retira el resumen previo y permite recuperar sin datos persistidos", async () => {
  const load = vi
    .spyOn(workSummaryApi, "get")
    .mockResolvedValueOnce(summary)
    .mockRejectedValueOnce(new ApiError(403, "denied"))
    .mockResolvedValueOnce(empty);
  render(<Root />);
  await screen.findByText("12");
  await userEvent.click(
    screen.getByRole("button", { name: "Actualizar mi trabajo" }),
  );
  await screen.findByText("No se pudo consultar el resumen.");
  expect(screen.queryByText("Maestra de trabajo sintética")).toBeNull();
  expect(screen.queryByText("12")).toBeNull();
  await userEvent.click(
    screen.getByRole("button", { name: "Reintentar resumen" }),
  );
  await within(screen.getByLabelText("Mi trabajo")).findByText(
    /No tienes borradores ni importaciones pendientes/,
  );
  expect(load).toHaveBeenCalledTimes(3);
  expect(localStorage.length).toBe(0);
});
it("cambio de contexto aborta la lectura anterior y descarta resultados tardíos", async () => {
  let resolve: (value: MasterHomeSummary) => void = () => {};
  const load = vi
    .spyOn(workSummaryApi, "get")
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    )
    .mockResolvedValueOnce(empty);
  const { rerender } = render(<Root />);
  await waitFor(() => expect(load).toHaveBeenCalledOnce());
  const signal = load.mock.calls[0][0]!;
  rerender(<Root context="session-two" />);
  expect(signal.aborted).toBe(true);
  await within(screen.getByLabelText("Mi trabajo")).findByText(
    /No tienes borradores ni importaciones pendientes/,
  );
  resolve(summary);
  await waitFor(() =>
    expect(screen.queryByText("Maestra de trabajo sintética")).toBeNull(),
  );
});
it("visor sin trabajo recibe estado vacío útil sin tareas o actividad ficticia", async () => {
  vi.spyOn(workSummaryApi, "get").mockResolvedValue(empty);
  render(<Root />);
  await within(screen.getByLabelText("Mi trabajo")).findByText(
    /No tienes borradores ni importaciones pendientes/,
  );
  expect(screen.queryByRole("link")).toBeNull();
  expect(
    screen.queryByRole("heading", { name: /Borradores abiertos/ }),
  ).toBeNull();
});
