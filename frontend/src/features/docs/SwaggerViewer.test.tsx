// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { SwaggerViewer } from "./SwaggerViewer";
import { api } from "../../shared/api/accessClient";
import type { SwaggerRequest } from "./docsTransport";
const schema = {
  openapi: "3.1.0",
  info: { title: "Contrato sintético de prueba", version: "synthetic-test" },
  paths: {},
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ciclo de vida del visor aislado", () => {
  it("ignora respuestas y bloquea solicitudes del contexto anterior antes del desmontaje", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      vi.fn(function () {
        return { observe: vi.fn(), disconnect: vi.fn() };
      }),
    );
    const onResponse = vi.fn();
    render(
      <SwaggerViewer
        schema={schema}
        onResponse={onResponse}
        onError={vi.fn()}
      />,
    );
    const frame = screen.getByTitle(
      "Contrato y operaciones de la API",
    ) as HTMLIFrameElement;
    frame.contentWindow!.document.body.innerHTML =
      '<div id="swagger-root"></div>';
    const factory = vi
      .fn()
      .mockReturnValue({ specActions: { updateUrl: vi.fn() } });
    Object.assign(frame.contentWindow!, { SwaggerUIBundle: factory });
    fireEvent.load(frame);
    const options = factory.mock.calls[0][0];
    api.clear();
    await options.responseInterceptor({
      url: "/api/v1/auth/logout",
      status: 204,
    });
    expect(onResponse).not.toHaveBeenCalled();
    await expect(
      options.requestInterceptor({ url: "/api/v1/auth/me" }),
    ).rejects.toThrow(/sesión del visor/);
  });
  it("configura recursos locales, desmonta el marco y detiene callbacks pendientes", async () => {
    const observer = { observe: vi.fn(), disconnect: vi.fn() };
    vi.stubGlobal(
      "ResizeObserver",
      vi.fn(function () {
        return observer;
      }),
    );
    const { unmount } = render(
      <SwaggerViewer schema={schema} onResponse={vi.fn()} onError={vi.fn()} />,
    );
    const frame = screen.getByTitle(
      "Contrato y operaciones de la API",
    ) as HTMLIFrameElement;
    const updateUrl = vi.fn();
    const factory = vi.fn().mockReturnValue({ specActions: { updateUrl } });
    const win = frame.contentWindow!;
    win.document.body.innerHTML = '<div id="swagger-root"></div>';
    Object.assign(win, { SwaggerUIBundle: factory });
    fireEvent.load(frame);
    expect(factory).toHaveBeenCalledWith(
      expect.objectContaining({
        spec: schema,
        validatorUrl: null,
        persistAuthorization: false,
        queryConfigEnabled: false,
        deepLinking: false,
      }),
    );
    expect(frame.srcdoc).not.toContain("https://");
    expect(updateUrl).toHaveBeenCalledWith(
      new URL("/api/schema/", window.location.origin).href,
    );
    expect(frame.srcdoc).toContain("swagger-ui");
    expect(observer.observe).toHaveBeenCalledOnce();
    await act(async () => {
      document.documentElement.dataset.theme = "dark";
    });
    expect(win.document.documentElement.dataset.theme).toBe("dark");
    const intercept = factory.mock.calls[0][0].requestInterceptor as (
      r: SwaggerRequest,
    ) => Promise<SwaggerRequest>;
    unmount();
    expect(screen.queryByTitle("Contrato y operaciones de la API")).toBeNull();
    expect(observer.disconnect).toHaveBeenCalled();
    await expect(intercept({ url: "/api/v1/auth/me" })).rejects.toThrow(
      "El visor se ha cerrado",
    );
  });
});
