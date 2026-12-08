// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  within,
  waitFor,
  act,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createMemoryRouter,
  RouterProvider,
  useNavigate,
  useParams,
} from "react-router";
import { AccountsPage } from "./AccountsPage";
import { accountsApi } from "./api";
import {
  api,
  ApiError,
  type Me,
  type User,
} from "../../shared/api/accessClient";
const user: User = {
  area_memberships: [
    {
      area: { id: "area-com", code: "COM", name: "Comercial sintético" },
      role: "operator",
    },
    {
      area: { id: "area-stc", code: "STC", name: "Servicio técnico sintético" },
      role: null,
    },
  ],
  id: "target",
  display_name: "Persona sintética",
  first_name: "Persona",
  last_name: "Sintética",
  email: "target@tfm.test",
  status: "active",
  scope_id: "a",
  created_at: "",
  updated_at: "1",
};
function identity(capabilities = ["accounts.read", "accounts.update"]): Me {
  return {
    user: { ...user, id: "actor" },
    configuration: {
      sections: ["profile", "security", "own_permissions", "users"],
      contexts: [
        {
          scope_id: "a",
          area: { id: "area-com", code: "COM", name: "Comercial sintético" },
          role: "administrator",
          users_scope: "area",
          supervisor_id: null,
        },
      ],
      permission_groups: [],
    },
    session: { idle_expires_at: "", absolute_expires_at: "" },
    capabilities: capabilities.map((capability) => ({
      id: capability,
      capability,
      scope_id: "a",
      resource_id: null,
      effective_scope: "area" as const,
      user_id: "actor",
      delegable: true,
      granted_by: "actor",
      granted_at: "",
    })),
  } as Me;
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
function setup(me = identity(), initial = "/users") {
  vi.spyOn(accountsApi, "teamAssignment").mockResolvedValue({
    user_id: user.id,
    scope_id: user.scope_id,
    revision: 1,
    area: { id: "area-com", code: "COM", name: "Comercial sintético" },
    current_assignment: null,
    eligible_supervisors: [],
    available_actions: [],
  });
  const users = vi.spyOn(accountsApi, "users").mockResolvedValue({
    count: 1,
    next: null,
    previous: null,
    results: [user],
  });
  vi.spyOn(accountsApi, "summary").mockResolvedValue({
    total: 1,
    active: 1,
    inactive: 0,
    pending: 0,
  });
  vi.spyOn(accountsApi, "user").mockResolvedValue(user);
  function Route() {
    const { id } = useParams();
    const navigate = useNavigate();
    return (
      <AccountsPage
        me={me}
        selectedId={id}
        navigate={navigate}
        refresh={async () => {}}
      />
    );
  }
  const router = createMemoryRouter(
    [
      { path: "/users/:id?", element: <Route /> },
      { path: "/profile", element: <h1>Perfil propio</h1> },
    ],
    { initialEntries: [initial] },
  );
  render(<RouterProvider router={router} />);
  return { router, users };
}
async function openPersonalEditor() {
  await userEvent.click(
    await screen.findByRole("button", {
      name: "Ver detalle de Persona sintética",
    }),
  );
  await userEvent.click(
    await screen.findByRole("button", { name: "Editar datos personales" }),
  );
}
it("conserva lista/filtros y devuelve foco; protege cambios y bloqueo durante PATCH", async () => {
  const { router, users } = setup();
  const trigger = await screen.findByRole("button", {
    name: "Ver detalle de Persona sintética",
  });
  const row = screen.getByRole("row", { name: /Persona sintética/ });
  expect(within(row).getByTitle("Comercial sintético").textContent).toBe("COM");
  expect(within(row).getByText("Operador")).toBeTruthy();
  expect(within(row).getByText("Sin rol asignado")).toBeTruthy();
  const search = screen.getByLabelText("Buscar nombre o correo");
  await userEvent.type(search, "pendiente de aplicar");
  await userEvent.click(trigger);
  await userEvent.click(
    await screen.findByRole("button", { name: "Editar datos personales" }),
  );
  const modal = await screen.findByRole("dialog", { name: "Editar usuario" });
  const first = await within(modal).findByLabelText("Nombres");
  expect(screen.getByRole("row", { name: /Persona sintética/ })).toBe(row);
  expect(users).toHaveBeenCalledOnce();
  expect((search as HTMLInputElement).value).toBe("pendiente de aplicar");
  await userEvent.type(first, " nueva");
  await userEvent.click(
    within(modal).getByRole("button", { name: "Cancelar" }),
  );
  expect(
    await within(modal).findByText(/Tienes cambios sin guardar/),
  ).toBeTruthy();
  await userEvent.click(
    within(modal).getByRole("button", { name: "Seguir aquí" }),
  );
  let finish!: (user: User) => void;
  const patch = vi.spyOn(accountsApi, "updateUser").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await userEvent.click(
    within(modal).getByRole("button", { name: "Guardar cambios" }),
  );
  expect(
    (
      within(modal).getByRole("button", {
        name: "Cerrar usuario",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  await act(async () => {
    await router.navigate("/users");
  });
  expect(await within(modal).findByText(/Espera a que termine/)).toBeTruthy();
  await userEvent.click(
    within(modal).getByRole("button", { name: "Seguir aquí" }),
  );
  users.mockRejectedValue(new ApiError(503, "service_unavailable"));
  await act(async () =>
    finish({
      ...user,
      first_name: "Persona nueva",
      display_name: "Persona nueva Sintética",
      updated_at: "2",
    }),
  );
  await within(modal).findByText("Cambios guardados.");
  expect(patch).toHaveBeenCalledWith("target", {
    first_name: "Persona nueva",
    last_name: "Sintética",
  });
  await userEvent.click(within(modal).getByRole("button", { name: "Cerrar" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(document.activeElement).toBe(trigger);
  expect(screen.getByRole("row", { name: /Persona nueva Sintética/ })).toBe(
    row,
  );
  expect((search as HTMLInputElement).value).toBe("pendiente de aplicar");
});
it("abre URL directa y descarta mediante Atrás sin editar fuera de alcance", async () => {
  const { router } = setup(identity(["accounts.read"]), "/users/target");
  const modal = await screen.findByRole("dialog");
  await within(modal).findByText("target@tfm.test", { selector: "dd" });
  expect(
    within(modal).queryByRole("button", { name: "Editar datos personales" }),
  ).toBeNull();
  expect(screen.queryByRole("combobox", { name: "Área" })).toBeNull();
  await act(async () => {
    await router.navigate("/users");
  });
  expect(screen.queryByRole("dialog")).toBeNull();
});
it("mantiene selección explícita con varios accesos y no edita la cuenta propia", async () => {
  const me = identity();
  me.capabilities.push({ ...me.capabilities[0], id: "read-b", scope_id: "b" });
  me.user.id = user.id;
  setup(me);
  await screen.findByRole("button", {
    name: "Ver detalle de Persona sintética",
  });
  expect(screen.getByRole("combobox", { name: "Área" })).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Editar a Persona sintética" }),
  ).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Mi perfil" }));
  await screen.findByRole("heading", { name: "Perfil propio" });
});
it("retira el detalle ante denegación y no conserva el editor autorizado anteriormente", async () => {
  setup();
  vi.spyOn(accountsApi, "updateUser").mockRejectedValue(
    new ApiError(403, "forbidden"),
  );
  await openPersonalEditor();
  const modal = await screen.findByRole("dialog", { name: "Editar usuario" });
  await within(modal).findByLabelText("Nombres");
  await userEvent.click(
    within(modal).getByRole("button", { name: "Guardar cambios" }),
  );
  await within(modal).findByText(/El acceso a esta cuenta cambió/);
  expect(within(modal).queryByLabelText("Nombres")).toBeNull();
  expect(within(modal).queryByText("target@tfm.test")).toBeNull();
});
it("Atrás ofrece descarte y cierra sin enviar cambios", async () => {
  const { router } = setup();
  const patch = vi.spyOn(accountsApi, "updateUser");
  await openPersonalEditor();
  const modal = await screen.findByRole("dialog", { name: "Editar usuario" });
  await userEvent.type(
    await within(modal).findByLabelText("Nombres"),
    " sin guardar",
  );
  await act(async () => {
    await router.navigate(-1);
  });
  await within(modal).findByText(/Tienes cambios sin guardar/);
  await userEvent.click(
    within(modal).getByRole("button", { name: "Descartar cambios y salir" }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(patch).not.toHaveBeenCalled();
});
it("libera el modal después de confirmar área/rol y permite cerrarlo al desmontar el editor", async () => {
  const { organizationManagement: management, organizationPreview: preview } =
    await import("./organizationFixtures");
  setup();
  vi.spyOn(accountsApi, "accessManagement").mockResolvedValue({
    ...management,
    memberships: management.memberships.map((member) => ({
      ...member,
      role: "viewer" as const,
    })),
  });
  vi.spyOn(accountsApi, "previewAccess").mockResolvedValue({
    ...preview,
    effects: { ...preview.effects, grants_to_add: [] },
  });
  vi.spyOn(accountsApi, "confirmAccess").mockResolvedValue({
    user: { ...user, updated_at: "2" },
    revision: 5,
  });
  await openPersonalEditor();
  let modal = await screen.findByRole("dialog", { name: "Editar usuario" });
  await within(modal).findByLabelText("Nombres");
  await userEvent.click(
    within(modal).getByRole("button", { name: "Área principal" }),
  );
  await within(modal).findByLabelText("Área principal");
  expect(
    within(modal).queryByRole("button", { name: "Eliminar usuario" }),
  ).toBeNull();
  expect(
    within(modal).queryByRole("button", { name: "Proponer permisos del rol" }),
  ).toBeNull();
  expect(within(modal).queryByLabelText("Rol organizativo")).toBeNull();
  await userEvent.type(
    within(modal).getByLabelText("Motivo del cambio de acceso"),
    "Prueba de cierre sintética",
  );
  await userEvent.click(
    within(modal).getByRole("button", {
      name: "Revisar efectos antes de guardar",
    }),
  );
  await within(modal).findByRole("heading", {
    name: "Revisar efectos del cambio",
  });
  await userEvent.click(
    within(modal).getByRole("checkbox", { name: /He revisado el área/ }),
  );
  await userEvent.click(
    within(modal).getByRole("button", {
      name: "Confirmar área principal",
    }),
  );
  modal = await screen.findByRole("dialog", { name: "Detalle de usuario" });
  await waitFor(() =>
    expect(
      (
        within(modal).getByRole("button", {
          name: "Cerrar",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  await userEvent.click(within(modal).getByRole("button", { name: "Cerrar" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});
