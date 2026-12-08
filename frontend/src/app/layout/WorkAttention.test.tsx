// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { api } from "../../shared/api/accessClient";
import { WorkAttention } from "../../features/workspace/WorkAttention";
import { syntheticMe } from "../../features/masters/testFixtures";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.clear();
});
it("solo consulta solicitudes después de comprobar la facultad de revisión", async () => {
  const request = vi.spyOn(api, "request").mockImplementation(async (path) => {
    if (path === "/users/access-request-options")
      return { can_review_access_requests: false };
    return { count: 2, results: [], next: null, previous: null };
  });
  render(
    <MemoryRouter>
      <WorkAttention me={syntheticMe} />
    </MemoryRouter>,
  );
  expect(
    (await screen.findByRole("link", { name: /2 operaciones/ })).getAttribute(
      "href",
    ),
  ).toBe("/operations");
  expect(
    request.mock.calls.some(([path]) =>
      path.startsWith("/users/access-requests?"),
    ),
  ).toBe(false);
});
