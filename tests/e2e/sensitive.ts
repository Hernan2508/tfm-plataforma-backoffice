import {
  test,
  expect,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";

export async function openNavigation(page: Page) {
  const toggle = page.getByRole("button", { name: "Abrir menú", exact: true });
  if (await toggle.isVisible()) await toggle.click();
  const navigation = page.getByRole("navigation", { name: "Principal" });
  await expect(navigation).toBeVisible();
  const configuration = navigation.getByRole("button", {
    name: "Configuración",
    exact: true,
  });
  if (
    (await configuration.count()) &&
    (await configuration.getAttribute("aria-expanded")) === "false"
  )
    await configuration.click();
  return navigation;
}

export async function openUserMenu(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Mi cuenta", exact: true });
  if (!(await dialog.isVisible()))
    await page.getByRole("button", { name: /^Menú de / }).click();
  await expect(dialog).toBeVisible();
  return dialog;
}

export async function logoutFromMenu(page: Page) {
  const menu = await openUserMenu(page);
  await menu
    .getByRole("button", { name: "Cerrar sesión", exact: true })
    .click();
}

export async function textContrastSample(locator: Locator) {
  return locator.evaluate((element) => {
    const luminance = (color: string) =>
      color
        .match(/[\d.]+/g)!
        .slice(0, 3)
        .map(Number)
        .reduce((sum, value, index) => {
          const v = value / 255;
          const linear =
            v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
          return sum + linear * [0.2126, 0.7152, 0.0722][index];
        }, 0);
    let parent: Element | null = element;
    let backdrop = "rgb(255, 255, 255)";
    while (parent) {
      const color = getComputedStyle(parent).backgroundColor;
      if (color !== "transparent" && !color.endsWith(", 0)")) {
        backdrop = color;
        break;
      }
      parent = parent.parentElement;
    }
    const foreground = luminance(getComputedStyle(element).color);
    const background = luminance(backdrop);
    return (
      (Math.max(foreground, background) + 0.05) /
      (Math.min(foreground, background) + 0.05)
    );
  });
}

export function createAppContext(browser: Browser) {
  const { viewport, isMobile, hasTouch } = test.info().project.use;
  return browser.newContext({
    baseURL: process.env.INC001_BASE_URL,
    viewport,
    isMobile,
    hasTouch,
  });
}

export async function fillSecret(locator: Locator, value: string) {
  try {
    await locator.fill(value);
  } catch {
    throw new Error(
      "No se pudo introducir el secreto sintético; valor omitido.",
    );
  }
}

export async function openLink(page: Page, value: string) {
  const url = new URL(value);
  const base = new URL(process.env.INC001_BASE_URL!);
  if (
    url.protocol !== "http:" ||
    !["localhost", "127.0.0.1"].includes(url.hostname) ||
    url.port !== base.port
  ) {
    throw new Error(
      "El enlace recibido no pertenece al entorno local de aceptación; URL omitida.",
    );
  }
  try {
    await page.goto(value);
  } catch {
    throw new Error("No se pudo abrir el enlace sintético; URL omitida.");
  }
}
