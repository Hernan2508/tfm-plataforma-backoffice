// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cropPhoto, cropRectangle } from "./photoCrop";
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it("encuadra por coordenadas de origen y zoom sin salir de los píxeles de la foto", () => {
  expect(cropRectangle(1200, 800, { zoom: 1, x: 50, y: 50 })).toEqual({
    x: 200,
    y: 0,
    size: 800,
  });
  expect(cropRectangle(1200, 800, { zoom: 2, x: 100, y: 100 })).toEqual({
    x: 800,
    y: 400,
    size: 400,
  });
  expect(cropRectangle(800, 1200, { zoom: 2, x: 0, y: 0 })).toEqual({
    x: 0,
    y: 0,
    size: 400,
  });
});
it("rechaza dimensiones excesivas antes de dibujar y limita controles corruptos", () => {
  expect(() => cropRectangle(4097, 1, { zoom: 1, x: 50, y: 50 })).toThrow(
    /4096/,
  );
  expect(() => cropRectangle(3000, 3000, { zoom: 1, x: 50, y: 50 })).toThrow(
    /megapíxeles/,
  );
  expect(cropRectangle(600, 600, { zoom: 100, x: -10, y: 500 })).toEqual({
    x: 0,
    y: 400,
    size: 200,
  });
});
it("prepara una imagen cuadrada nueva y libera su URL incluso si el origen no cumple límites", async () => {
  const revoke = vi.fn();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = () => "blob:local";
      static revokeObjectURL = revoke;
    },
  );
  let width = 1200;
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = width;
      naturalHeight = 800;
      src = "";
      decode = vi.fn().mockResolvedValue(undefined);
    },
  );
  const draw = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: draw,
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
    this: HTMLCanvasElement,
    callback,
  ) {
    expect(this.width).toBe(512);
    expect(this.height).toBe(512);
    callback(new Blob(["pixels"], { type: "image/png" }));
  });
  const original = new File(["original"], "origen.jpg", { type: "image/jpeg" });
  const result = await cropPhoto(original, { zoom: 2, x: 100, y: 100 });
  expect(result).not.toBe(original);
  expect(result.name).toBe("foto-perfil.png");
  expect(result.type).toBe("image/png");
  expect(draw.mock.calls[0].slice(1)).toEqual([
    800, 400, 400, 400, 0, 0, 512, 512,
  ]);
  width = 5000;
  await expect(cropPhoto(original, { zoom: 1, x: 50, y: 50 })).rejects.toThrow(
    /4096/,
  );
  expect(revoke).toHaveBeenCalledTimes(2);
  expect(draw).toHaveBeenCalledOnce();
});
