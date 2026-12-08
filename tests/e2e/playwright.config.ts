import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";

const baseURL = process.env.INC001_BASE_URL;
if (
  process.env.INC001_REQUIRE_READY === "true" &&
  (!baseURL ||
    !process.env.INC001_FIXTURES ||
    !existsSync(process.env.INC001_FIXTURES) ||
    (process.env.INC001_MAIL_REQUIRED !== "false" &&
      !process.env.INC001_MAILPIT_URL))
) {
  throw new Error(
    "Regresión requiere URL y fixtures propios, y Mailpit salvo selección explícita sin correo",
  );
}
if (baseURL) {
  const url = new URL(baseURL);
  if (
    url.protocol !== "http:" ||
    !["localhost", "127.0.0.1"].includes(url.hostname)
  ) {
    throw new Error(
      "Las pruebas requieren HTTP localhost con datos sintéticos",
    );
  }
}

export default defineConfig({
  testDir: "./specs",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  projects: [
    { name: "desktop", use: { viewport: { width: 1440, height: 900 } } },
    {
      name: "mobile",
      use: {
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
  reporter: "line",
  outputDir: process.env.INC001_E2E_OUTPUT || "./.artifacts",
  use: { baseURL, trace: "off", screenshot: "off", video: "off" },
});
