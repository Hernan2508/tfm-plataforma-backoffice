// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Form } from "./forms";
import { Pagination } from "./feedback";
afterEach(cleanup);
it("paginar dentro de un formulario no envía una mutación", async () => {
  const submit = vi.fn().mockResolvedValue(undefined);
  const setPage = vi.fn();
  render(
    <Form submit={submit}>
      <Pagination
        page={1}
        data={{ count: 200, next: "?page=2", previous: null, results: [] }}
        setPage={setPage}
      />
    </Form>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Siguiente" }));
  expect(setPage).toHaveBeenCalledWith(2);
  expect(submit).not.toHaveBeenCalled();
});
