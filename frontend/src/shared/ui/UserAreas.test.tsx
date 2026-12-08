// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { UserAreaSummary, UserMembershipColumn } from "./UserAreas";
import type { User } from "../api/accessClient";
afterEach(cleanup);
const memberships: NonNullable<User["area_memberships"]> = [
  {
    area: { id: "area-stc", code: "STC", name: "Servicio técnico sintético" },
    role: "administrator",
  },
  {
    area: { id: "area-com", code: "COM", name: "Comercial sintético" },
    role: null,
  },
];
it("muestra pares reales de área y rol sin deducirlos del scope o permisos", () => {
  render(<UserAreaSummary user={{ area_memberships: memberships }} />);
  expect(
    screen.getByText("Servicio técnico sintético").closest("li")?.textContent,
  ).toContain("Administrador");
  expect(
    screen.getByText("Comercial sintético").closest("li")?.textContent,
  ).toContain("Sin rol asignado");
});
it("no inventa pertenencia para datos ausentes ni array vacío", () => {
  const { rerender } = render(<UserAreaSummary user={{}} />);
  expect(screen.getByText("Sin área asignada")).toBeTruthy();
  rerender(<UserAreaSummary user={{ area_memberships: [] }} />);
  expect(screen.getByText("Sin área asignada")).toBeTruthy();
});
it("mantiene el orden y contexto de área en columnas separadas", () => {
  const { rerender } = render(
    <UserMembershipColumn
      user={{ area_memberships: memberships }}
      field="area"
    />,
  );
  expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
    "Servicio técnico sintético",
    "Comercial sintético",
  ]);
  rerender(
    <UserMembershipColumn
      user={{ area_memberships: memberships }}
      field="role"
    />,
  );
  expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
    "Servicio técnico sintético: Administrador",
    "Comercial sintético: Sin rol asignado",
  ]);
  rerender(
    <UserMembershipColumn
      user={{ area_memberships: [memberships[0]] }}
      field="role"
    />,
  );
  expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
    "Servicio técnico sintético: Administrador",
  ]);
});
