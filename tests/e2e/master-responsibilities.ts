import {
  expect,
  type Page,
  type TestInfo,
  type Locator,
} from "@playwright/test";
import type { components } from "../../frontend/src/contract";

export type ResponsibilityQA = {
  owner_id: string;
  candidate_id: string;
  candidate_name: string;
  outsider_name: string;
  candidate_grant_ids: string[];
};

type Assignment = components["schemas"]["MasterResponsibilityAssignment"];
type State = components["schemas"]["MasterResponsibilities"];
type Update = Extract<
  components["schemas"]["MasterResponsibilitiesUpdate"],
  { expected_revision: number }
>;
type Candidates = components["schemas"]["MasterResponsibilityCandidatesPage"];

export async function checkIconActions(page: Page, controls: Locator) {
  expect(await controls.count()).toBeGreaterThan(0);
  await page.keyboard.press("Tab");
  for (const control of await controls.all()) {
    await expect(control.locator("svg")).toHaveCount(1);
    expect((await control.textContent())?.trim()).toBe("");
    expect(await control.getAttribute("aria-label")).toBeTruthy();
    const tooltip = await control.getAttribute("data-tooltip");
    expect(tooltip).toBeTruthy();
    await expect(control).toHaveAttribute("title", tooltip!);
    if (!(await control.isDisabled())) {
      await control.focus();
      await expect(control).toBeFocused();
      const bubble = page
        .locator(".table-action-tooltip")
        .filter({ hasText: tooltip! });
      await expect(bubble).toBeVisible();
    }
  }
}

export async function checkIconEdges(
  page: Page,
  controls: Locator,
  info: TestInfo,
  name: string,
) {
  const count = await controls.count();
  expect(count).toBeGreaterThanOrEqual(2);
  await page.keyboard.press("Tab");
  for (const [edge, index] of [
    ["primero", 0],
    ["ultimo", count - 1],
  ] as const) {
    const control = controls.nth(index);
    await control.focus();
    await expect(control).toBeFocused();
    await expect(control).toBeInViewport({ ratio: 1 });
    const title = await control.getAttribute("data-tooltip");
    expect(title).toBeTruthy();
    const bubble = page
      .locator(".table-action-tooltip")
      .filter({ hasText: title! });
    await expect(bubble).toBeVisible();
    await expect(bubble).toBeInViewport({ ratio: 1 });
    const limits = await control.evaluate((element) => {
      const dialog = element.closest("dialog")?.getBoundingClientRect();
      return {
        left: dialog?.left ?? 0,
        right: dialog?.right ?? innerWidth,
        top: dialog?.top ?? 0,
        bottom: dialog?.bottom ?? innerHeight,
      };
    });
    const box = (await bubble.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(limits.left);
    expect(box.y).toBeGreaterThanOrEqual(limits.top);
    expect(box.x + box.width).toBeLessThanOrEqual(limits.right);
    expect(box.y + box.height).toBeLessThanOrEqual(limits.bottom);
    expect(
      await page
        .locator("main#content")
        .evaluate((element) => element.scrollWidth <= element.clientWidth),
    ).toBe(true);
    await page.screenshot({
      path: info.outputPath(`tooltip-${name}-${edge}.png`),
      animations: "disabled",
    });
  }
}

// Alta y baja por UI; CAS y perímetro se verifican contra las respuestas reales.
export async function checkMultipleResponsibilities(
  page: Page,
  masterId: string,
  fixture: ResponsibilityQA,
  name: string,
  info: TestInfo,
) {
  const base = `/api/v1/masters/${masterId}`;
  const read = async () => {
    const response = await page.request.get(`${base}/responsibilities`);
    expect(response.status()).toBe(200);
    return response.json() as Promise<State>;
  };
  const post = async (body: Update) => {
    const csrf = await page.request.get("/api/v1/auth/csrf");
    expect(csrf.status()).toBe(200);
    const { csrf_token } = await csrf.json();
    return page.request.post(`${base}/responsibilities`, {
      data: body,
      headers: { "X-CSRFToken": csrf_token },
    });
  };
  let state = await read();
  expect(state.master_id).toBe(masterId);
  expect(state.available_actions).toContain("update");
  // La nueva cohorte no depende del backfill de designaciones de una migración.
  if (
    !state.assignments.some(
      (item: Assignment) => item.responsible.id === fixture.owner_id,
    )
  ) {
    const seeded = await post({
      expected_revision: state.revision,
      add_user_ids: [fixture.owner_id],
      remove_assignment_ids: [],
    });
    expect(seeded.status()).toBe(200);
    state = await seeded.json();
  }
  const owner = state.assignments.find(
    (item: Assignment) => item.responsible.id === fixture.owner_id,
  );
  expect(Boolean(owner)).toBe(true);
  expect(owner!.role).toBe("supervisor");
  const search = async (q: string) => {
    const response = await page.request.get(
      `${base}/responsibilities/candidates?${new URLSearchParams({ q, page: "1", page_size: "10" })}`,
    );
    expect(response.status()).toBe(200);
    const data: Candidates = await response.json();
    for (const identity of data.results) {
      expect(Object.keys(identity).sort()).toEqual(["display_name", "id"]);
    }
    return data;
  };
  const candidates = await search(fixture.candidate_name);
  expect(
    candidates.results.some(
      (item: { id: string }) => item.id === fixture.candidate_id,
    ),
  ).toBe(true);
  expect((await search(fixture.outsider_name)).count).toBe(0);
  const body = {
    expected_revision: state.revision,
    add_user_ids: [fixture.candidate_id],
    remove_assignment_ids: [],
  };
  await page.goto(`/masters/${masterId}`);
  const trigger = page.getByRole("button", {
    name: "Gestionar responsables",
    exact: true,
  });
  await trigger.click();
  const dialog = page.getByRole("dialog", {
    name: `Responsables de ${name}`,
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole("button", { name: "Agregar responsable", exact: true })
    .click();
  await dialog
    .getByLabel("Buscar candidato por nombre", { exact: true })
    .fill(fixture.candidate_name);
  const searched = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === `${base}/responsibilities/candidates` &&
      url.searchParams.get("q") === fixture.candidate_name
    );
  });
  await dialog
    .getByRole("button", { name: "Buscar personas", exact: true })
    .click();
  expect((await searched).status()).toBe(200);
  await dialog
    .getByRole("combobox", { name: "Persona a designar", exact: true })
    .selectOption(fixture.candidate_id);
  const updating = () =>
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `${base}/responsibilities` &&
        response.request().method() === "POST",
    );
  const additionPending = updating();
  await dialog
    .getByRole("button", { name: "Confirmar nuevo responsable", exact: true })
    .click();
  const addition = await additionPending;
  expect(addition.status()).toBe(200);
  expect(addition.request().postDataJSON()).toEqual(body);
  const added = await addition.json();
  expect(added.revision).toBe(state.revision + 1);
  expect(
    added.assignments.map((item: Assignment) => item.responsible.id).sort(),
  ).toEqual([fixture.owner_id, fixture.candidate_id].sort());
  expect(
    added.assignments.every((item: Assignment) => item.ended_at === null),
  ).toBe(true);
  const detail = await page.request.get(base);
  expect(detail.status()).toBe(200);
  expect(
    (await detail.json()).responsibles
      .map((person: { id: string }) => person.id)
      .sort(),
  ).toEqual([fixture.owner_id, fixture.candidate_id].sort());
  if (info.project.name === "desktop") {
    expect((await post(body)).status()).toBe(409);
    expect(await read()).toEqual(added);
  }
  expect((await search(fixture.candidate_name)).count).toBe(0);
  const assignment = added.assignments.find(
    (item: Assignment) => item.responsible.id === fixture.candidate_id,
  );
  expect(assignment.role).toBe("viewer");
  const removeBody = {
    expected_revision: added.revision,
    add_user_ids: [],
    remove_assignment_ids: [assignment.id],
  };
  const widths = info.project.name === "desktop" ? [1440] : [390, 320];
  for (const width of widths) {
    await page.setViewportSize({ width, height: width <= 800 ? 844 : 900 });
    for (const theme of ["light", "dark"]) {
      const toggle = page.getByRole("button", {
        name: theme === "light" ? "Activar tema claro" : "Activar tema oscuro",
        exact: true,
      });
      // El modal superior impide accionar la cabecera: cerrar conserva el DTO servidor.
      await page.keyboard.press("Escape");
      await expect(dialog).not.toBeVisible();
      await expect(trigger).toBeFocused();
      if (await toggle.isVisible()) await toggle.click();
      await trigger.click();
      await expect(
        dialog.getByRole("heading", { name: "Responsables · 2", exact: true }),
      ).toBeVisible();
      await expect(
        dialog.getByRole("cell", { name: "Supervisor", exact: true }),
      ).toHaveCount(1);
      await expect(
        dialog.getByRole("cell", { name: "Visor", exact: true }),
      ).toHaveCount(1);
      await expect(
        dialog.getByRole("list", { name: "Leyenda de acciones", exact: true }),
      ).toBeVisible();
      await checkIconActions(page, dialog.locator(".table-icon-action"));
      expect(
        await dialog.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBe(true);
      await expect(dialog.locator(".modal-footer button")).toBeInViewport();
      await page.screenshot({
        path: info.outputPath(`responsables-dos-${width}-${theme}.png`),
        animations: "disabled",
      });
    }
  }
  await dialog
    .getByRole("button", {
      name: `Retirar designación de ${fixture.candidate_name}`,
      exact: true,
    })
    .click();
  await expect(dialog).toContainText(
    "La cuenta, sus permisos y el historial se conservan",
  );
  const removalPending = updating();
  await dialog
    .getByRole("button", {
      name: "Confirmar retirada de designación",
      exact: true,
    })
    .click();
  const removal = await removalPending;
  expect(removal.status()).toBe(200);
  expect(removal.request().postDataJSON()).toEqual(removeBody);
  const removed = await removal.json();
  expect(removed.revision).toBe(added.revision + 1);
  expect(removed.assignments).toHaveLength(1);
  expect(removed.assignments[0].id).toBe(owner!.id);
  expect(removed.assignments[0].responsible.id).toBe(fixture.owner_id);
  expect(
    (await search(fixture.candidate_name)).results.some(
      (item: { id: string }) => item.id === fixture.candidate_id,
    ),
  ).toBe(true);
  await expect(
    dialog.getByRole("heading", { name: "Responsables · 1", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: info.outputPath("responsables-retirada-conserva-otro.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(trigger).toBeFocused();
}

export async function checkResponsibilityCandidateUnchanged(
  page: Page,
  fixture: ResponsibilityQA,
) {
  const response = await page.request.get("/api/v1/auth/me");
  expect(response.status()).toBe(200);
  const me = await response.json();
  expect(me.user.id).toBe(fixture.candidate_id);
  expect(me.user.status).toBe("active");
  expect(me.user.archived_at).toBeNull();
  expect(
    me.capabilities.map((grant: { id: string }) => grant.id).sort(),
  ).toEqual([...fixture.candidate_grant_ids].sort());
}
