import { test, expect, type Page } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { fillSecret } from "../sensitive";

const file = process.env.INC001_FIXTURES;
const fixture =
  file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
test.skip(
  !fixture?.team_profiles || !process.env.INC001_BASE_URL,
  "Requiere cohorte exclusiva y freeze UI",
);

async function loginProfile(
  page: Page,
  actor: { email: string; password: string },
) {
  await page.goto("/login");
  await page.getByLabel("Correo", { exact: true }).fill(actor.email);
  await fillSecret(
    page.getByLabel("Contraseña", { exact: true }),
    actor.password,
  );
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Inicio", exact: true }),
  ).toBeVisible();
}

test("Configuracion simplificada perfil modal seguridad usuarios", async ({
  page,
}, info) => {
  test.setTimeout(150_000);
  page.setDefaultTimeout(10_000);
  const actor = fixture.team_profiles.admin;
  await loginProfile(page, actor);
  let writes = 0;
  page.on("request", (req) => {
    if (
      new URL(req.url()).pathname === "/api/v1/profile" &&
      req.method() === "PATCH"
    )
      writes++;
  });
  const readProfile = async () => {
    const response = await page.request.get("/api/v1/profile");
    expect(response.status()).toBe(200);
    return response.json();
  };
  const notices = async () =>
    (await (await page.request.get("/api/v1/notifications")).json())
      .count as number;
  const card = () =>
    page.locator("section.card").filter({
      has: page.getByRole("heading", {
        name: "Datos personales y contacto laboral",
        exact: true,
      }),
    });
  const shot = async (name: string, theme: string) => {
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await page.screenshot({
      path: info.outputPath(`${name}-${theme}.png`),
      animations: "disabled",
    });
  };
  let expected = await readProfile();
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 844 : 900 });
    for (const theme of ["light", "dark"]) {
      const toggle = page.getByRole("button", {
        name: /^Activar tema (claro|oscuro)$/,
      });
      await expect(toggle).toBeVisible();
      if ((await page.locator("html").getAttribute("data-theme")) !== theme)
        await toggle.click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await page.goto("/profile");
      if (process.env.INC001_CONFIGURATION_PHASE === "photo") {
        await checkPhoto(page, fixture.avatars.png, async () =>
          shot(`${width}-foto-hover`, theme),
        );
        continue;
      }
      await expect(card()).toHaveCount(1);
      await expect(
        page.getByRole("heading", { name: "Ficha laboral", exact: true }),
      ).toHaveCount(0);
      await expect(page.locator(".profile-identity")).toHaveCount(0);
      await page
        .getByRole("button", { name: "Editar mi perfil", exact: true })
        .click();
      const modal = page.getByRole("dialog", {
        name: "Editar mi perfil",
        exact: true,
      });
      const beforeCancel = writes;
      await modal
        .getByLabel("Ciudad (opcional)", { exact: true })
        .fill("QA cancelar sin guardar");
      await modal
        .getByRole("button", { name: "Cancelar", exact: true })
        .click();
      await modal
        .getByRole("button", { name: "Descartar cambios", exact: true })
        .click();
      await expect(modal).toHaveCount(0);
      expect(writes).toBe(beforeCancel);
      expect(await readProfile()).toMatchObject({
        city: expected.city,
        phone: expected.phone,
        extension: expected.extension,
        job_title: expected.job_title,
      });
      await page
        .getByRole("button", { name: "Editar mi perfil", exact: true })
        .click();
      await expect(
        modal.getByLabel("Nombres", { exact: true }),
      ).toHaveAttribute("required", "");
      await expect(
        modal.getByLabel("Apellidos", { exact: true }),
      ).toHaveAttribute("required", "");
      await expect(
        modal.getByRole("textbox", { name: "Correo", exact: true }),
      ).toHaveCount(0);
      await expect(modal).toContainText(actor.email);
      for (const label of [
        "Edad (opcional)",
        "Ciudad (opcional)",
        "Teléfono laboral (opcional)",
        "Anexo (opcional)",
        "Cargo (opcional)",
      ])
        await expect(
          modal.getByLabel(label, { exact: true }),
        ).not.toHaveAttribute("required");
      const values = {
        first_name: `QA Perfil ${width} ${theme}`,
        last_name: "Unificado",
        age: 37,
        city: "Lima QA",
        phone: "+51 999 123 456",
        extension: "QA-21",
        job_title: "Cargo privado QA",
      };
      if (theme === "dark") {
        for (const [label, value] of [
          ["Edad (opcional)", expected.age],
          ["Ciudad (opcional)", expected.city],
          ["Teléfono laboral (opcional)", expected.phone],
          ["Anexo (opcional)", expected.extension],
          ["Cargo (opcional)", expected.job_title],
        ] as const)
          await expect(modal.getByLabel(label, { exact: true })).toHaveValue(
            String(value),
          );
      }
      await modal
        .getByLabel("Nombres", { exact: true })
        .fill(values.first_name);
      await modal
        .getByLabel("Apellidos", { exact: true })
        .fill(values.last_name);
      if (theme === "light") {
        for (const [label, value] of [
          ["Edad (opcional)", values.age],
          ["Ciudad (opcional)", values.city],
          ["Teléfono laboral (opcional)", values.phone],
          ["Anexo (opcional)", values.extension],
          ["Cargo (opcional)", values.job_title],
        ] as const)
          await modal.getByLabel(label, { exact: true }).fill(String(value));
      }
      await modal
        .getByRole("button", { name: "Guardar mi perfil", exact: true })
        .scrollIntoViewIfNeeded();
      const modalBounds = await modal.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const save = [...element.querySelectorAll("button")]
          .find((button) => button.textContent?.includes("Guardar mi perfil"))!
          .getBoundingClientRect();
        return { left: box.left, right: box.right, saveBottom: save.bottom };
      });
      expect(modalBounds.left).toBeGreaterThanOrEqual(0);
      expect(modalBounds.right).toBeLessThanOrEqual(width);
      expect(modalBounds.saveBottom).toBeLessThanOrEqual(
        page.viewportSize()!.height,
      );
      await shot(`${width}-perfil-modal`, theme);
      const countBefore = await notices();
      const saved = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/v1/profile" &&
          response.request().method() === "PATCH",
      );
      await modal
        .getByRole("button", { name: "Guardar mi perfil", exact: true })
        .click();
      const response = await saved;
      expect(response.status()).toBe(200);
      expect(response.request().postDataJSON()).toEqual(values);
      expected = await response.json();
      await expect(modal).toHaveCount(0);
      await expect(card()).toContainText(values.first_name);
      await expect(card()).toContainText(values.phone);
      await expect(card()).toContainText(values.job_title);
      await expect(
        page.getByRole("button", {
          name: `Menú de ${expected.display_name}`,
          exact: true,
        }),
      ).toBeVisible();
      await expect.poll(notices).toBe(countBefore + 1);
      await page.reload();
      expect(await readProfile()).toMatchObject(values);
      expect(await notices()).toBe(countBefore + 1);
      await card().scrollIntoViewIfNeeded();
      await shot(`${width}-perfil-guardado`, theme);
      await checkPhoto(page, fixture.avatars.png, async () =>
        shot(`${width}-foto-hover`, theme),
      );
      await page.goto("/security");
      const sessions = page.locator("section.card").filter({
        has: page.getByRole("heading", {
          name: "Mis dispositivos y sesiones",
          exact: true,
        }),
      });
      await expect(sessions).toHaveCount(1);
      const current = sessions
        .locator(".own-session-list > li")
        .filter({ hasText: "Esta sesión" });
      await expect(current).toContainText("Límite por inactividad");
      await expect(current).toContainText("Límite absoluto");
      await expect(
        current.getByRole("button", { name: /^Editar alias de / }),
      ).toHaveText("Editar alias");
      await current.getByRole("button", { name: /^Editar alias de / }).hover();
      await shot(`${width}-alias-hover`, theme);
      for (const label of ["Límite por inactividad", "Límite absoluto"])
        await expect(page.getByText(label, { exact: true })).toHaveCount(1);
      await sessions.locator(".own-sessions-revoke-all > summary").click();
      const closeAll = sessions.getByRole("button", {
        name: "Cerrar todas mis sesiones",
        exact: true,
      });
      await expect(
        sessions.getByRole("checkbox", {
          name: "Confirmo el cierre de todas mis sesiones",
          exact: true,
        }),
      ).not.toBeChecked();
      await expect(closeAll).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Seguridad de acceso", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", {
          name: "Mi historial de seguridad",
          exact: true,
        }),
      ).toBeVisible();
      await sessions.scrollIntoViewIfNeeded();
      await shot(`${width}-seguridad`, theme);
      let releaseInitial: () => void = () => {};
      let initialReady: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        releaseInitial = resolve;
      });
      const ready = new Promise<void>((resolve) => {
        initialReady = resolve;
      });
      let intercepted = false;
      await page.route("**/api/v1/users?*", async (route) => {
        if (intercepted || route.request().method() !== "GET")
          return route.continue();
        intercepted = true;
        const actual = await route.fetch();
        initialReady();
        await held;
        await route.fulfill({ response: actual });
      });
      await page.goto("/users");
      try {
        await ready;
        const initialFrame = page.locator(".accounts-initial-frame");
        await expect(initialFrame).toBeVisible();
        expect(
          Math.abs(
            (await initialFrame.evaluate((element) => element.clientHeight)) -
              (Math.max(
                540,
                Math.min(900, page.viewportSize()!.height * 0.78),
              ) +
                155),
          ),
        ).toBeLessThanOrEqual(2);
        expect(
          await initialFrame.evaluate(
            (element) => element.scrollWidth <= element.clientWidth,
          ),
        ).toBe(true);
        await initialFrame.scrollIntoViewIfNeeded();
        await shot(`${width}-usuarios-inicial`, theme);
      } finally {
        releaseInitial();
      }
      const input = page.getByLabel("Buscar nombre o correo", { exact: true });
      await input.fill(`qa-team-${fixture.run_id}`);
      const searched = page.waitForResponse((result) => {
        const url = new URL(result.url());
        return (
          url.pathname === "/api/v1/users" &&
          url.searchParams.get("search") === `qa-team-${fixture.run_id}`
        );
      });
      await page.getByRole("button", { name: "Buscar", exact: true }).click();
      expect((await searched).status()).toBe(200);
      const table = page.getByRole("table", {
        name: "Usuarios autorizados",
        exact: true,
      });
      const ownRow = table.locator("tbody tr").filter({ hasText: actor.email });
      await expect(ownRow).toHaveCount(1);
      const viewport = page.locator(".accounts-table-scroll");
      const height = await viewport.evaluate((element) => element.clientHeight);
      expect(
        Math.abs(
          height -
            Math.max(540, Math.min(900, (width === 320 ? 844 : 900) * 0.78)),
        ),
      ).toBeLessThanOrEqual(2);
      const headers = await table
        .locator("th")
        .evaluateAll((elements) =>
          elements.map((element) => getComputedStyle(element).textAlign),
        );
      expect(headers.every((align) => align === "center")).toBe(true);
      const resizer = table.getByRole("separator", {
        name: "Ancho de Área",
        exact: true,
      });
      const priorWidth = Number(await resizer.getAttribute("aria-valuenow"));
      await resizer.focus();
      await resizer.press("ArrowRight");
      expect(
        Number(await resizer.getAttribute("aria-valuenow")),
      ).toBeGreaterThan(priorWidth);
      await resizer.press("ArrowLeft");
      expect(Number(await resizer.getAttribute("aria-valuenow"))).toBe(
        priorWidth,
      );
      const consult = table
        .locator("tbody tr")
        .filter({ hasText: fixture.team_profiles.operator.email })
        .getByRole("button", { name: /^Consultar equipo y supervisor de / });
      await consult.hover();
      await shot(`${width}-supervisor-hover`, theme);
      const self = ownRow.getByRole("button", {
        name: "Ver mi perfil",
        exact: true,
      });
      await self.scrollIntoViewIfNeeded();
      await shot(`${width}-usuarios`, theme);
      await self.click();
      await expect(
        page.getByRole("heading", { name: "Mi perfil", exact: true }),
      ).toBeVisible();
    }
  }
});

test("Configuracion resumen agrupado visual", async ({ page }, info) => {
  test.setTimeout(60_000);
  page.setDefaultTimeout(10_000);
  await loginProfile(page, fixture.team_profiles.admin);
  let writes = 0;
  page.on("request", (req) => {
    if (
      new URL(req.url()).pathname === "/api/v1/profile" &&
      req.method() === "PATCH"
    )
      writes++;
  });
  const response = await page.request.get("/api/v1/profile");
  expect(response.status()).toBe(200);
  const profile = await response.json();
  expect(profile.first_name.length + profile.last_name.length).toBeGreaterThan(
    40,
  );
  expect(profile.email.length).toBeGreaterThan(60);
  expect(profile).toMatchObject({
    age: null,
    city: null,
    phone: null,
    extension: null,
    job_title: null,
  });
  const widths =
    process.env.INC001_SUMMARY_WIDTHS === "320" ? [320] : [1440, 320, 1920];
  for (const width of widths) {
    await page.setViewportSize({ width, height: width === 320 ? 844 : 1080 });
    for (const theme of ["light", "dark"]) {
      const toggle = page.getByRole("button", {
        name: /^Activar tema (claro|oscuro)$/,
      });
      await expect(toggle).toBeVisible();
      if ((await page.locator("html").getAttribute("data-theme")) !== theme)
        await toggle.click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await page.goto("/profile");
      const card = page.locator(".profile-details");
      await expect(card).toHaveCount(1);
      const personal = card.locator(".profile-summary-group").filter({
        has: page.getByRole("heading", {
          name: "Datos personales",
          exact: true,
        }),
      });
      const contact = card.locator(".profile-summary-group").filter({
        has: page.getByRole("heading", {
          name: "Contacto laboral",
          exact: true,
        }),
      });
      await expect(personal.locator("dt")).toHaveText([
        "Nombres",
        "Apellidos",
        "Edad",
        "Ciudad",
      ]);
      await expect(contact.locator("dt")).toHaveText([
        /^Correo\s*Solo lectura$/,
        "Teléfono laboral",
        "Anexo",
        "Cargo",
      ]);
      await expect(personal.locator("dd")).toHaveText([
        profile.first_name,
        profile.last_name,
        "Sin indicar",
        "Sin indicar",
      ]);
      await expect(contact.locator("dd")).toHaveText([
        profile.email,
        "Sin indicar",
        "Sin indicar",
        "Sin indicar",
      ]);
      const edit = page.getByRole("button", {
        name: "Editar mi perfil",
        exact: true,
      });
      await expect(edit).toHaveCount(1);
      if (width === 1440 && theme === "light") {
        await edit.click();
        const modal = page.getByRole("dialog", {
          name: "Editar mi perfil",
          exact: true,
        });
        await expect(
          modal.getByRole("button", { name: "Guardar mi perfil", exact: true }),
        ).toBeDisabled();
        await modal
          .getByRole("button", { name: "Cancelar", exact: true })
          .click();
        await expect(modal).toHaveCount(0);
        await expect(edit).toBeFocused();
        expect(writes).toBe(0);
      }
      await card.scrollIntoViewIfNeeded();
      const contained = await card.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const groups = [...element.querySelectorAll(".profile-summary-group")];
        return {
          card: element.scrollWidth <= element.clientWidth,
          page: document.documentElement.scrollWidth <= innerWidth,
          groups: groups.every((group) => {
            const bounds = group.getBoundingClientRect();
            return (
              bounds.left >= box.left &&
              bounds.right <= box.right &&
              group.scrollWidth <= group.clientWidth &&
              [...group.querySelectorAll("dt,dd")].every((item) => {
                const range = document.createRange();
                range.selectNodeContents(item);
                return [...range.getClientRects()].every(
                  (rect) =>
                    rect.left >= bounds.left && rect.right <= bounds.right,
                );
              })
            );
          }),
        };
      });
      expect(contained).toEqual({ card: true, page: true, groups: true });
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      if (width === 320) {
        await page
          .locator("main#content")
          .evaluate((element) => element.scrollTo(0, 0));
        await page.screenshot({
          path: info.outputPath(`resumen-${width}-${theme}-superior.png`),
          animations: "disabled",
        });
        await contact.scrollIntoViewIfNeeded();
        await page.screenshot({
          path: info.outputPath(`resumen-${width}-${theme}-contacto.png`),
          animations: "disabled",
        });
      } else {
        await card.screenshot({
          path: info.outputPath(`resumen-${width}-${theme}.png`),
          animations: "disabled",
        });
      }
    }
  }
  expect(writes).toBe(0);
});

async function checkPhoto(
  page: Page,
  png: string,
  capture: () => Promise<void>,
) {
  await page.getByLabel("Elegir foto", { exact: true }).setInputFiles({
    name: "qa-perfil.png",
    mimeType: "image/png",
    buffer: Buffer.from(png, "base64"),
  });
  await expect(
    page.getByRole("slider", { name: "Acercamiento", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("slider", { name: "Acercamiento", exact: true })
    .press("End");
  await page
    .getByRole("button", { name: "Restablecer encuadre", exact: true })
    .click();
  await expect(
    page.getByRole("slider", { name: "Acercamiento", exact: true }),
  ).toHaveValue("1");
  const saved = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/profile/photo" &&
      response.request().method() === "PUT",
  );
  await page.getByRole("button", { name: "Guardar foto", exact: true }).click();
  expect((await saved).status()).toBe(200);
  const remove = page.getByRole("button", {
    name: "Eliminar foto",
    exact: true,
  });
  await expect(remove).toHaveClass(/profile-photo-delete/);
  await expect(remove).toBeEnabled();
  await expect
    .poll(() =>
      page
        .locator(".profile-photo-current img")
        .evaluate(
          (image) =>
            (image as HTMLImageElement).complete &&
            (image as HTMLImageElement).naturalWidth > 0,
        ),
    )
    .toBe(true);
  await remove.hover();
  await capture();
  const deleted = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/profile/photo" &&
      response.request().method() === "DELETE",
  );
  await remove.click();
  expect((await deleted).status()).toBe(204);
}
