// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { IdentityAvatar, privatePhotoSource } from "./IdentityAvatar";
afterEach(cleanup);
it("solo carga la foto privada de la persona y retira la imagen anterior al cambiar identidad", () => {
  expect(
    privatePhotoSource("a", "https://externo.test/api/v1/users/a/photo"),
  ).toBeUndefined();
  expect(privatePhotoSource("a", "/api/v1/users/b/photo")).toBeUndefined();
  expect(privatePhotoSource("a", "/api/v1/users/a/photo", "version")).toContain(
    "v=version",
  );
  const { container, rerender } = render(
    <IdentityAvatar
      userId="a"
      name="Nombre Uno"
      photoUrl="/api/v1/users/a/photo"
    />,
  );
  const first = container.querySelector("img")!;
  fireEvent.error(first);
  expect(container.textContent).toBe("NU");
  rerender(<IdentityAvatar userId="b" name="Otra Persona" />);
  expect(container.querySelector("img")).toBeNull();
  expect(container.textContent).toBe("OP");
});
