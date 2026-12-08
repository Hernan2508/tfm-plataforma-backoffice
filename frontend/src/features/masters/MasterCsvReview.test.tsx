// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { MasterCsvReview } from "./MasterCsvReview";
import { diagnosticSuggestion, diagnosticText } from "./diagnosticText";

afterEach(cleanup);

it("presenta repeticiones de DNI y filas idénticas como avisos separados de Maestra Personal", () => {
  render(
    <MasterCsvReview
      daily
      result={{
        status: "review_required",
        summary: {
          row_count: 7,
          error_count: 0,
          warning_count: 3,
          is_valid: true,
        },
        diagnostics: [
          {
            code: "duplicate_dni",
            severity: "warning",
            message: "DNI repetidos.",
            count: 2,
            row_numbers: [2, 4, 7],
            fields: ["DNI"],
          },
          {
            code: "duplicate_row",
            severity: "warning",
            message: "Filas idénticas.",
            count: 1,
            row_numbers: [2, 4],
            fields: [],
          },
        ],
      }}
    />,
  );
  expect(screen.getByText("DNI repetidos")).toBeTruthy();
  expect(screen.getByText("Filas idénticas")).toBeTruthy();
  expect(screen.getAllByText(/conserva todas las filas/i)).toHaveLength(2);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("muestra el error de campos clave incompletos como registros y celdas distintas", async () => {
  render(
    <MasterCsvReview
      result={{
        status: "rejected",
        summary: {
          row_count: 20,
          error_count: 3,
          warning_count: 0,
          is_valid: false,
        },
        diagnostics: [],
        observation_summary: {
          error_type_count: 1,
          error_record_count: 2,
          warning_type_count: 0,
          warning_record_count: 0,
          affected_record_count: 2,
          key_whitespace: {
            record_count: 1,
            cell_count: 2,
            row_numbers: [4],
            fields: ["Quiebre", "Estado_Tematico"],
          },
          groups: [
            {
              code: "required_key_blank",
              severity: "error",
              record_count: 2,
              occurrence_count: 3,
              row_numbers: [2, 4],
              fields: ["Motivo", "SubMotivo"],
            },
          ],
        },
      }}
    />,
  );
  const title = screen.getByText("Campos clave sin completar");
  const details = within(title.closest("details")!);
  expect(details.getByText("2 registros")).toBeTruthy();
  await userEvent.click(title);
  expect(details.getByText("Celdas clave vacías")).toBeTruthy();
  expect(details.getByText("3")).toBeTruthy();
  expect(details.getByText("Motivo, SubMotivo")).toBeTruthy();
  expect(screen.getByText("0 registros")).toBeTruthy();
  expect(screen.queryByText("Campos vacíos")).toBeNull();
  const spaces = within(
    screen.getByRole("complementary", { name: "Espacios en campos clave" }),
  );
  expect(
    spaces.getByText("Espacios al inicio o al final en campos clave"),
  ).toBeTruthy();
  expect(spaces.getByText(/1 registro · 2 celdas/)).toBeTruthy();
  expect(
    spaces.getByText(
      /Filas de ejemplo: 4. Columnas de ejemplo: Quiebre, Estado_Tematico/,
    ),
  ).toBeTruthy();
});

it("explica los obligatorios de Backs sin confundir celdas vacías con registros ni crear avisos", async () => {
  render(
    <MasterCsvReview
      result={{
        status: "rejected",
        summary: {
          row_count: 20,
          error_count: 3,
          warning_count: 0,
          is_valid: false,
        },
        diagnostics: [],
        observation_summary: {
          error_type_count: 1,
          error_record_count: 2,
          warning_type_count: 0,
          warning_record_count: 0,
          affected_record_count: 2,
          groups: [
            {
              code: "required_field_blank",
              severity: "error",
              record_count: 2,
              occurrence_count: 3,
              row_numbers: [2, 4],
              fields: ["Periodo", "Back_Office_BA", "Item"],
            },
          ],
        },
      }}
    />,
  );
  const title = screen.getByText("Campos obligatorios sin completar");
  const details = within(title.closest("details")!);
  expect(details.getByText("2 registros")).toBeTruthy();
  await userEvent.click(title);
  expect(details.getByText("Celdas obligatorias vacías")).toBeTruthy();
  expect(details.getByText("3")).toBeTruthy();
  expect(details.getByText("Periodo, Back_Office_BA, Item")).toBeTruthy();
  expect(
    details.getByText(/Las columnas opcionales pueden quedar vacías/),
  ).toBeTruthy();
  expect(
    within(screen.getByText("Avisos").closest("div")!).getByText("0 registros"),
  ).toBeTruthy();
  expect(screen.queryByText("Campos vacíos")).toBeNull();
  expect(diagnosticText("required_field_blank")).toBe(
    "Campo obligatorio sin completar",
  );
  expect(diagnosticSuggestion("required_field_blank")).toContain(
    "Completa las columnas obligatorias indicadas",
  );
});

const duplicate = {
  code: "duplicate_key",
  severity: "error",
  message: "Hay filas que repiten la clave.",
  count: 1,
  row_numbers: [2, 3],
  fields: ["Código"],
} as const;

it("muestra el resumen de registros únicos y separa las repeticiones adicionales", async () => {
  render(
    <MasterCsvReview
      result={{
        status: "rejected",
        summary: {
          row_count: 100,
          error_count: 95,
          warning_count: 400,
          is_valid: false,
        },
        diagnostics: Array.from({ length: 20 }, () => ({
          ...duplicate,
          row_numbers: [...duplicate.row_numbers],
          fields: [...duplicate.fields],
        })),
        observation_summary: {
          error_type_count: 2,
          error_record_count: 100,
          warning_type_count: 1,
          warning_record_count: 60,
          affected_record_count: 100,
          groups: [
            {
              code: "duplicate_key",
              severity: "error",
              record_count: 100,
              occurrence_count: 90,
              row_numbers: [2, 3, 8],
              fields: ["Código"],
            },
            {
              code: "period_mismatch",
              severity: "error",
              record_count: 5,
              occurrence_count: 5,
              row_numbers: [3, 7],
              fields: ["Periodo"],
            },
            {
              code: "blank_value",
              severity: "warning",
              record_count: 60,
              occurrence_count: 400,
              row_numbers: [2, 9],
              fields: ["Descripción"],
            },
          ],
        },
      }}
    />,
  );
  expect(screen.getByText("2 tipos")).toBeTruthy();
  expect(screen.getByText("1 tipo")).toBeTruthy();
  expect(screen.getByText(/100 registros afectados en total/)).toBeTruthy();
  const observations = within(
    screen.getByRole("list", { name: "Observaciones del archivo" }),
  );
  expect(observations.getAllByRole("listitem")).toHaveLength(3);
  expect(observations.getAllByText("Claves duplicadas")).toHaveLength(1);
  expect(observations.getByText("100 registros")).toBeTruthy();
  const details = observations
    .getByText("Claves duplicadas")
    .closest("details")!;
  expect(details.open).toBe(false);
  await userEvent.click(within(details).getByText("Claves duplicadas"));
  expect(details.open).toBe(true);
  expect(within(details).getByText("Repeticiones adicionales")).toBeTruthy();
  expect(within(details).getByText("90")).toBeTruthy();
  expect(within(details).getByText("2, 3, 8")).toBeTruthy();
  expect(within(details).getByText("Código")).toBeTruthy();
});

it("agrupa toda la muestra histórica y distingue sus ocurrencias de los totales", () => {
  render(
    <MasterCsvReview
      result={{
        status: "rejected",
        summary: {
          row_count: 100,
          error_count: 95,
          warning_count: 0,
          is_valid: false,
        },
        diagnostics: Array.from({ length: 14 }, (_, index) => ({
          ...duplicate,
          row_numbers: [index + 2, index + 3],
          fields: ["Código"],
        })),
      }}
    />,
  );
  expect(screen.getByText("La fuente no se registró")).toBeTruthy();
  expect(screen.getByText("1 tipo en la muestra")).toBeTruthy();
  expect(screen.getByText("95 ocurrencias")).toBeTruthy();
  expect(screen.getByText("14 ocurrencias en la muestra")).toBeTruthy();
  expect(screen.queryByText(/registros afectados en total/)).toBeNull();
  expect(
    screen.queryByRole("complementary", { name: "Espacios en campos clave" }),
  ).toBeNull();
  expect(screen.getAllByText("Claves duplicadas")).toHaveLength(1);
});

it("muestra los números de origen al revisar avisos y no presenta el resultado como error", async () => {
  render(
    <MasterCsvReview
      result={{
        status: "review_required",
        summary: {
          row_count: 30,
          error_count: 0,
          warning_count: 1,
          is_valid: true,
        },
        diagnostics: [
          {
            code: "blank_value",
            severity: "warning",
            message: "Hay celdas vacías.",
            count: 1,
            row_numbers: [27],
            fields: ["Descripción"],
          },
        ],
      }}
    />,
  );
  const observations = within(
    screen.getByRole("list", { name: "Observaciones del archivo" }),
  );
  const details = observations.getByText("Campos vacíos").closest("details")!;
  await userEvent.click(within(details).getByText("Campos vacíos"));
  expect(within(details).getByText("27")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});
