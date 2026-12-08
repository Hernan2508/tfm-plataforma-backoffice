// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider, useLocation } from "react-router";
import { MasterDraftDialog } from "./MasterDraftDialog";
import { MasterPeriodDialog } from "./MasterPeriodDialog";
import * as downloads from "./download";
import { MasterEditorPage } from "./MasterEditorPage";
import { mastersApi } from "./api";
import { api, ApiError } from "../../shared/api/accessClient";
import {
  syntheticMaster,
  syntheticDraft,
  syntheticSource,
  syntheticImport,
  syntheticMe,
  keyId,
  masterId,
  draftId,
  importId,
} from "./testFixtures";
beforeEach(() => {
  vi.spyOn(mastersApi, "registerCsvSource").mockResolvedValue(registered());
  vi.spyOn(mastersApi, "createDraft").mockResolvedValue(syntheticDraft);
  vi.spyOn(mastersApi, "createImport").mockResolvedValue(syntheticImport);
  vi.spyOn(mastersApi, "get").mockResolvedValue(syntheticMaster);
  vi.spyOn(mastersApi, "draft").mockResolvedValue(syntheticDraft);
  vi.spyOn(mastersApi, "import").mockResolvedValue(syntheticImport);
  vi.spyOn(mastersApi, "queryImportRows").mockResolvedValue({
    context: {
      kind: "import",
      id: importId,
      schema_id: syntheticDraft.schema.id,
      revision: syntheticImport.revision,
    },
    total_count: 2,
    count: 2,
    page: 1,
    page_size: 50,
    next_page: null,
    previous_page: null,
    results: [
      {
        id: "row-a",
        source_row_number: 2,
        values: { [keyId]: "001" },
        diagnostics: syntheticImport.diagnostics,
      },
      {
        id: "row-b",
        source_row_number: 3,
        values: { [keyId]: "001" },
        diagnostics: syntheticImport.diagnostics,
      },
    ],
  });
});
function registered() {
  return {
    status: "registered" as const,
    master_revision: syntheticMaster.revision + 1,
    source: { ...syntheticSource, status: "available" as const },
    summary: {
      row_count: syntheticSource.row_count,
      error_count: 0,
      warning_count: 0,
      is_valid: true,
    },
  };
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
function CreatedDraftTarget() {
  const { state } = useLocation();
  const notice = (state as { notice?: string } | null)?.notice;
  return (
    <>
      <h1>Borrador vacío elegido</h1>
      {notice && <p role="status">{notice}</p>}
    </>
  );
}

function dialog(mode?: "manual" | "csv", kind = syntheticMaster.kind) {
  const onRegistered = vi.fn();
  const daily = kind === "personal";
  const periodProps = {
    master: {
      ...syntheticMaster,
      kind,
      period_granularity: daily ? ("day" as const) : undefined,
    },
    context: "synthetic-new-draft",
    onClose: vi.fn(),
  };
  const router = createMemoryRouter([
    {
      path: "/",
      element:
        mode === "csv" ? (
          <MasterPeriodDialog
            {...periodProps}
            mode="csv"
            onRegistered={onRegistered}
          />
        ) : mode === "manual" ? (
          <MasterPeriodDialog
            {...periodProps}
            mode="manual"
            onCreated={vi.fn()}
          />
        ) : (
          <MasterDraftDialog
            master={syntheticMaster}
            context="synthetic-new-draft"
            sources={[syntheticSource]}
            onCreated={vi.fn()}
            onClose={vi.fn()}
          />
        ),
    },
    {
      path: `/masters/${masterId}/drafts/${draftId}`,
      element: <CreatedDraftTarget />,
    },
    {
      path: `/masters/${masterId}/drafts/${draftId}/imports/${importId}`,
      element: (
        <MasterEditorPage
          masterId={masterId}
          documentId={importId}
          draftId={draftId}
          mode="import"
          me={syntheticMe}
        />
      ),
    },
  ]);
  render(<RouterProvider router={router} />);
  fireEvent.change(
    screen.getByLabelText(
      `${daily ? "Fecha" : "Periodo"} del ${mode === "csv" ? "archivo" : "borrador"}`,
    ),
    { target: { value: daily ? "2026-04-28" : "2026-10" } },
  );
  return { onRegistered, router };
}
it("octubre exige elegir origen y prepara filas de fuente bloqueada sin confirmar ni publicar", async () => {
  const confirm = vi.spyOn(mastersApi, "confirmImport");
  const publish = vi.spyOn(mastersApi, "publish");
  dialog();
  await userEvent.click(
    screen.getByRole("button", { name: "Preparar datos del borrador" }),
  );
  expect(mastersApi.createDraft).not.toHaveBeenCalled();
  expect(
    screen.getByRole("option", { name: /original-sintetico.csv.*2 filas/ }),
  ).toBeTruthy();
  await userEvent.selectOptions(
    screen.getByLabelText("Cómo cargar los datos"),
    syntheticSource.id,
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Preparar datos del borrador" }),
  );
  expect(screen.queryByRole("alert")?.textContent ?? "").toBe("");
  await screen.findByRole("grid");
  expect(
    screen.getByRole("button", { name: "Código, fila 1: 001" }),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Código, fila 2: 001" }),
  ).toBeTruthy();
  expect(mastersApi.createDraft).toHaveBeenCalledWith(masterId, {
    expected_revision: syntheticMaster.revision,
    period: "2026-10",
    source_id: syntheticSource.id,
  });
  expect(mastersApi.createImport).toHaveBeenCalledWith(
    masterId,
    draftId,
    {
      expected_revision: syntheticDraft.revision,
      source_id: syntheticSource.id,
      mode: "replace",
    },
    expect.any(Function),
    expect.any(AbortSignal),
  );
  expect(confirm).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
});
it("cambiar periodo retira la fuente anterior y exige elegir de nuevo", async () => {
  dialog();
  await userEvent.selectOptions(
    screen.getByLabelText("Cómo cargar los datos"),
    syntheticSource.id,
  );
  fireEvent.change(screen.getByLabelText("Periodo del borrador"), {
    target: { value: "2026-11" },
  });
  expect(
    (screen.getByLabelText("Cómo cargar los datos") as HTMLSelectElement).value,
  ).toBe("");
  expect(
    screen.queryByRole("option", { name: /original-sintetico.csv/ }),
  ).toBeNull();
  await userEvent.click(
    screen.getByRole("button", { name: "Preparar datos del borrador" }),
  );
  expect(mastersApi.createDraft).not.toHaveBeenCalled();
});
it("un borrador sin datos solo se crea al elegir vacío y confirmarlo expresamente", async () => {
  dialog();
  await userEvent.selectOptions(
    screen.getByLabelText("Cómo cargar los datos"),
    "empty",
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Crear borrador vacío" }),
  );
  expect(mastersApi.createDraft).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole("checkbox", {
      name: "Confirmo crear un borrador sin datos.",
    }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Crear borrador vacío" }),
  );
  await screen.findByRole("heading", { name: "Borrador vacío elegido" });
  expect(mastersApi.createDraft).toHaveBeenCalledWith(masterId, {
    expected_revision: syntheticMaster.revision,
    period: "2026-10",
  });
  expect(mastersApi.createImport).not.toHaveBeenCalled();
});
it("subir archivo prepara una previsualización con CAS en lugar de abrir el editor vacío", async () => {
  dialog();
  await userEvent.selectOptions(
    screen.getByLabelText("Cómo cargar los datos"),
    "upload",
  );
  const file = new File(
    ["Codigo,Descripcion,Periodo\n001,Sintético,202610"],
    "sintetico.csv",
    { type: "text/csv" },
  );
  await userEvent.upload(screen.getByLabelText("Archivo CSV o XLSX"), file);
  expect(
    (screen.getByLabelText("Archivo CSV o XLSX") as HTMLInputElement)
      .files?.[0],
  ).toBe(file);
  // El FileList simulado conserva valueMissing en jsdom. Se verifica el handler de envío con el archivo seleccionado.
  fireEvent.submit(document.querySelector("form")!);
  await screen.findByRole("grid");
  const body = vi.mocked(mastersApi.createImport).mock.calls[0][2] as FormData;
  expect(body.get("expected_revision")).toBe(String(syntheticDraft.revision));
  expect(body.get("file")).toBe(file);
  expect(body.get("mode")).toBe("replace");
});
it("subir archivo sin selección no crea un borrador aunque se invoque el envío", async () => {
  dialog();
  await userEvent.selectOptions(
    screen.getByLabelText("Cómo cargar los datos"),
    "upload",
  );
  fireEvent.submit(document.querySelector("form")!);
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(mastersApi.createDraft).not.toHaveBeenCalled();
});

it("Crear manualmente abre directamente un borrador vacío del periodo elegido", async () => {
  dialog("manual");
  expect(
    screen.getByRole("dialog", { name: "Crear manualmente" }),
  ).toBeTruthy();
  await userEvent.click(
    screen.getByRole("button", { name: "Crear borrador vacío" }),
  );
  await screen.findByRole("heading", { name: "Borrador vacío elegido" });
  expect(mastersApi.createDraft).toHaveBeenCalledExactlyOnceWith(masterId, {
    expected_revision: syntheticMaster.revision,
    period: "2026-10",
  });
  expect(mastersApi.createImport).not.toHaveBeenCalled();
});

it("Maestra Personal crea un borrador manual para un día exacto", async () => {
  dialog("manual", "personal");
  expect(screen.getByLabelText("Fecha del borrador").getAttribute("type")).toBe(
    "date",
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Crear borrador vacío" }),
  );
  await screen.findByRole("heading", { name: "Borrador vacío elegido" });
  expect(mastersApi.createDraft).toHaveBeenCalledExactlyOnceWith(masterId, {
    expected_revision: syntheticMaster.revision,
    period: "2026-04-28",
  });
  expect(mastersApi.createImport).not.toHaveBeenCalled();
});

it.each(["matriz_unica", "backs_agrupados"] as const)(
  "la guía de clave compuesta aparece sólo donde corresponde: %s",
  (kind) => {
    dialog("csv", kind);
    const rule = screen.queryByText(
      /La combinación de los cinco campos debe ser única/,
    );
    if (kind === "matriz_unica") {
      for (const field of [
        "Quiebre",
        "Motivo",
        "SubMotivo",
        "SubNivel",
        "Estado_Tematico",
      ])
        expect(screen.getByText(field)).toBeTruthy();
      expect(rule?.textContent).toContain(
        "Las demás columnas de datos pueden quedar vacías.",
      );
    } else {
      expect(rule).toBeNull();
    }
  },
);

it("la guía de Backs distingue los tres campos obligatorios, la clave única y los opcionales", () => {
  dialog("csv", "backs_agrupados");
  const rule = within(
    screen.getByRole("heading", { name: "Campos obligatorios" }).parentElement!,
  );
  expect(rule.getAllByRole("listitem").map((item) => item.textContent)).toEqual(
    ["Periodo", "Back_Office_BA", "Item"],
  );
  expect(
    rule.getByText(/Back_Office_BA debe ser único en el archivo/),
  ).toBeTruthy();
  expect(rule.getByText(/Los espacios al inicio o al final/)).toBeTruthy();
  expect(
    rule.getByText(/Las demás columnas de datos pueden quedar vacías/),
  ).toBeTruthy();
  expect(screen.queryByText("Campos clave obligatorios")).toBeNull();
});

it("Importar CSV descarga plantilla sin escrituras y comprueba extensión y tamaño antes del registro", async () => {
  const blob = new Blob(["Codigo,Descripcion"], { type: "text/csv" });
  const download = vi
    .spyOn(mastersApi, "downloadCsvTemplate")
    .mockResolvedValue(blob);
  const save = vi.spyOn(downloads, "saveWorkbook").mockImplementation(() => {});
  dialog("csv");
  const user = userEvent.setup({ applyAccept: false });
  await user.click(
    screen.getByRole("button", { name: "Descargar plantilla CSV" }),
  );
  expect(download).toHaveBeenCalledExactlyOnceWith(
    masterId,
    expect.any(AbortSignal),
  );
  expect(save).toHaveBeenCalledExactlyOnceWith(blob, "plantilla-maestra.csv");
  expect(mastersApi.createDraft).not.toHaveBeenCalled();
  expect(mastersApi.createImport).not.toHaveBeenCalled();
  const input = screen.getByLabelText("Archivo CSV");
  const submit = screen.getByRole<HTMLButtonElement>("button", {
    name: "Subir archivo",
  });
  for (const file of [
    new File(["x"], "archivo.xlsx"),
    new File([], "vacio.csv"),
  ]) {
    await user.upload(input, file);
    expect(screen.getByRole("alert").textContent).toContain("CSV no vacío");
    expect(submit.disabled).toBe(true);
    expect(mastersApi.registerCsvSource).not.toHaveBeenCalled();
  }
});

const csvFile = () =>
  new File(["Codigo,Descripcion\n001,Sintético"], "sintetico.csv", {
    type: "text/csv",
  });

const csvInput = () => screen.getByLabelText("Archivo CSV");
const submitCsv = () => {
  // jsdom keeps required file inputs invalid after upload; browser QA clicks the real button.
  fireEvent.submit(csvInput().closest("form")!);
};

async function chooseCsv(file = csvFile()) {
  await userEvent.upload(csvInput(), file);
  expect(screen.queryByRole("radio")).toBeNull();
  submitCsv();
  return file;
}

function pendingCsv(status: "rejected" | "review_required" = "rejected") {
  const rejected = status === "rejected";
  return {
    status,
    summary: {
      row_count: 2,
      error_count: rejected ? 1 : 0,
      warning_count: rejected ? 0 : 1,
      is_valid: !rejected,
    },
    diagnostics: [
      {
        code: rejected ? "duplicate_key" : "blank_value",
        severity: rejected ? ("error" as const) : ("warning" as const),
        message: "Revisa las filas indicadas.",
        count: 1,
        row_numbers: [2, 3],
        fields: ["Codigo"],
      },
    ],
  };
}

it("Maestra Personal muestra Fecha AAAAMMDD, bloquea una fecha vacía y registra el día seleccionado", async () => {
  const { onRegistered } = dialog("csv", "personal");
  const date = screen.getByLabelText<HTMLInputElement>("Fecha del archivo");
  expect(date.type).toBe("date");
  expect(screen.getByText("AAAAMMDD")).toBeTruthy();
  expect(screen.getByText("20260428")).toBeTruthy();
  expect(screen.queryByText("Campos clave obligatorios")).toBeNull();
  const download = vi
    .spyOn(mastersApi, "downloadCsvTemplate")
    .mockResolvedValue(new Blob());
  const save = vi.spyOn(downloads, "saveWorkbook").mockImplementation(() => {});
  await userEvent.click(
    screen.getByRole("button", { name: "Descargar plantilla CSV" }),
  );
  expect(download).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledWith(
    expect.any(Blob),
    "plantilla-maestra-personal.csv",
  );
  fireEvent.change(date, { target: { value: "2026-02-29" } });
  expect(date.value).toBe("");
  const file = new File(
    ["Fecha,DNI\n20240229,00001"],
    "personal-sintetico.csv",
  );
  await userEvent.upload(csvInput(), file);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Subir archivo" })
      .disabled,
  ).toBe(true);
  submitCsv();
  await waitFor(() =>
    expect(csvInput().closest("form")?.getAttribute("aria-busy")).toBe("false"),
  );
  expect(mastersApi.registerCsvSource).not.toHaveBeenCalled();
  fireEvent.change(date, { target: { value: "2024-02-29" } });
  expect(screen.getByText("20240229")).toBeTruthy();
  submitCsv();
  await waitFor(() => expect(onRegistered).toHaveBeenCalledOnce());
  const [, body] = vi.mocked(mastersApi.registerCsvSource).mock.calls[0];
  expect(body.get("period")).toBe("2024-02-29");
  expect(body.get("file")).toBe(file);
  expect(mastersApi.createDraft).not.toHaveBeenCalled();
});

it.each(["matriz_unica", "backs_agrupados"] as const)(
  "registra el CSV de %s como fuente, sin crear borrador ni navegar al editor",
  async (kind) => {
    const confirm = vi.spyOn(mastersApi, "confirmImport");
    const publish = vi.spyOn(mastersApi, "publish");
    const { onRegistered, router } = dialog("csv", kind);
    const file = await chooseCsv();
    await waitFor(() =>
      expect(onRegistered).toHaveBeenCalledExactlyOnceWith(registered()),
    );
    const registration = vi.mocked(mastersApi.registerCsvSource);
    expect(registration).toHaveBeenCalledOnce();
    const [id, body] = registration.mock.calls[0];
    expect(id).toBe(masterId);
    expect(Object.fromEntries(body)).toEqual({
      expected_revision: String(syntheticMaster.revision),
      period: "2026-10",
      request_id: expect.any(String),
      file,
    });
    expect(router.state.location.pathname).toBe("/");
    expect(mastersApi.createDraft).not.toHaveBeenCalled();
    expect(mastersApi.createImport).not.toHaveBeenCalled();
    expect(mastersApi.queryImportRows).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  },
);

it.each(["matriz_unica", "backs_agrupados"] as const)(
  "un CSV con errores en %s deja los diagnósticos abiertos a revisión y no registra una fuente",
  async (kind) => {
    vi.mocked(mastersApi.registerCsvSource).mockResolvedValue(pendingCsv());
    const { onRegistered } = dialog("csv", kind);
    await chooseCsv();
    await screen.findByText("La fuente no se registró");
    const duplicates = screen.getByText("Claves duplicadas");
    await userEvent.click(duplicates);
    expect(duplicates.closest("details")?.open).toBe(true);
    expect(
      screen.getByText(/comparten la misma combinación de campos clave/),
    ).toBeTruthy();
    expect(
      screen.getByLabelText("Periodo del archivo").matches(":disabled"),
    ).toBe(false);
    expect(
      screen.queryByRole("button", { name: "Registrar fuente" }),
    ).toBeNull();
    expect(onRegistered).not.toHaveBeenCalled();
    expect(mastersApi.createDraft).not.toHaveBeenCalled();
  },
);

it("mantiene el archivo sin registrar hasta que la persona acepte los avisos y envíe la confirmación", async () => {
  const registration = vi
    .mocked(mastersApi.registerCsvSource)
    .mockResolvedValueOnce(pendingCsv("review_required"))
    .mockResolvedValue(registered());
  const { onRegistered } = dialog("csv", "backs_agrupados");
  await chooseCsv();
  await screen.findByText("Revisa los avisos del archivo");
  expect(registration).toHaveBeenCalledOnce();
  expect(onRegistered).not.toHaveBeenCalled();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Registrar fuente" })
      .disabled,
  ).toBe(true);
  submitCsv();
  expect(registration).toHaveBeenCalledOnce();
  await userEvent.click(
    screen.getByRole("checkbox", { name: /He revisado los avisos/ }),
  );
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Registrar fuente" })
      .disabled,
  ).toBe(false);
  submitCsv();
  await waitFor(() => expect(onRegistered).toHaveBeenCalledOnce());
  const [first, accepted] = registration.mock.calls.map((call) => call[1]);
  expect(first.get("acknowledge_warnings")).toBeNull();
  expect(Object.fromEntries(accepted)).toEqual({
    ...Object.fromEntries(first),
    acknowledge_warnings: "true",
  });
  expect(mastersApi.createDraft).not.toHaveBeenCalled();
});

it("cambiar el periodo invalida los avisos y la solicitud anterior", async () => {
  const registration = vi
    .mocked(mastersApi.registerCsvSource)
    .mockResolvedValueOnce(pendingCsv("review_required"))
    .mockResolvedValue(pendingCsv());
  dialog("csv", "backs_agrupados");
  await chooseCsv();
  await screen.findByText("Revisa los avisos del archivo");
  await userEvent.click(
    screen.getByRole("checkbox", { name: /He revisado los avisos/ }),
  );
  fireEvent.change(screen.getByLabelText("Periodo del archivo"), {
    target: { value: "2026-11" },
  });
  expect(screen.queryByRole("checkbox")).toBeNull();
  submitCsv();
  await screen.findByText("La fuente no se registró");
  const [first, next] = registration.mock.calls.map((call) => call[1]);
  expect(next.get("period")).toBe("2026-11");
  expect(next.get("request_id")).not.toBe(first.get("request_id"));
  expect(next.get("acknowledge_warnings")).toBeNull();
});

it("cambiar el archivo permite corregir errores con una nueva solicitud", async () => {
  const registration = vi
    .mocked(mastersApi.registerCsvSource)
    .mockResolvedValueOnce(pendingCsv())
    .mockResolvedValue(registered());
  const { onRegistered } = dialog("csv");
  await chooseCsv();
  await screen.findByText("La fuente no se registró");
  const corrected = new File(["Codigo\n001"], "corregido.csv");
  await chooseCsv(corrected);
  await waitFor(() => expect(onRegistered).toHaveBeenCalledOnce());
  const [first, next] = registration.mock.calls.map((call) => call[1]);
  expect(next.get("request_id")).not.toBe(first.get("request_id"));
  expect(next.get("file")).toBe(corrected);
});

it.each([false, true])(
  "con respuesta perdida conserva el registro exacto de la solicitud (aceptó avisos: %s)",
  async (acknowledge) => {
    const registration = vi.mocked(mastersApi.registerCsvSource);
    if (acknowledge)
      registration.mockResolvedValueOnce(pendingCsv("review_required"));
    registration
      .mockRejectedValueOnce(
        new ApiError(503, "service_unavailable", {}, 0, undefined, "timeout"),
      )
      .mockResolvedValue(registered());
    const { onRegistered } = dialog("csv");
    await chooseCsv();
    if (acknowledge) {
      await screen.findByText("Revisa los avisos del archivo");
      await userEvent.click(
        screen.getByRole("checkbox", { name: /He revisado los avisos/ }),
      );
      submitCsv();
    }
    await screen.findByText("Registro pendiente de confirmar");
    expect(csvInput().matches(":disabled")).toBe(true);
    expect(
      screen.getByLabelText("Periodo del archivo").matches(":disabled"),
    ).toBe(true);
    expect(screen.queryByText("La fuente no se registró")).toBeNull();
    expect(onRegistered).not.toHaveBeenCalled();
    await userEvent.click(
      screen.getByRole("button", { name: "Reintentar registro" }),
    );
    await waitFor(() => expect(onRegistered).toHaveBeenCalledOnce());
    const attempts = registration.mock.calls.map((call) => call[1]);
    expect(attempts).toHaveLength(acknowledge ? 3 : 2);
    expect(attempts.at(-1)).toBe(attempts.at(-2));
    expect(attempts.at(-1)?.get("acknowledge_warnings")).toBe(
      acknowledge ? "true" : null,
    );
    expect(mastersApi.createDraft).not.toHaveBeenCalled();
  },
);

it.each([403, 409])(
  "una respuesta %s tras el reintento bloquea otro envío",
  async (status) => {
    const registration = vi
      .mocked(mastersApi.registerCsvSource)
      .mockRejectedValueOnce(
        new ApiError(503, "service_unavailable", {}, 0, undefined, "network"),
      )
      .mockRejectedValue(
        new ApiError(status, status === 403 ? "permission_denied" : "conflict"),
      );
    const { onRegistered } = dialog("csv");
    await chooseCsv();
    await userEvent.click(
      await screen.findByRole("button", { name: "Reintentar registro" }),
    );
    await screen.findByText("No se pudo registrar la fuente");
    expect(
      screen.queryByRole("button", { name: "Reintentar registro" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Subir archivo" })).toBeNull();
    expect(csvInput().matches(":disabled")).toBe(true);
    expect(registration).toHaveBeenCalledTimes(2);
    expect(onRegistered).not.toHaveBeenCalled();
  },
);
