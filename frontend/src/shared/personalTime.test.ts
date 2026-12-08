import { expect, it } from "vitest";
import { cleanPersonalTimeZone, personalDate } from "./personalTime";
it("limita zonas personales y representa la misma fecha sin cambiar el instante", () => {
  expect(cleanPersonalTimeZone("Arbitrary/Zone")).toBe("America/Lima");
  expect(personalDate("invalid", "UTC")).toBe("No disponible");
  const instant = "2026-10-18T23:30:00Z";
  expect(personalDate(instant, "UTC")).not.toBe(
    personalDate(instant, "America/Lima"),
  );
  expect(personalDate(instant, "Arbitrary/Zone")).toBe(
    personalDate(instant, "America/Lima"),
  );
});
