import { describe, expect, it } from "vitest";
import { Linter } from "eslint";
import { boundaries } from "./eslint-boundaries.mjs";
function check(file, code) {
  return new Linter().verify(
    code,
    [
      {
        files: ["**/*.js"],
        plugins: { architecture: { rules: { boundaries } } },
        rules: { "architecture/boundaries": "error" },
      },
    ],
    { filename: `src/${file}.js` },
  );
}
describe("dirección de imports", () => {
  it.each([
    'import x from "../features/auth/api";',
    'export {x} from "../app/App";',
    'export * from "../features/auth/api";',
    'import("../app/App");',
  ])("bloquea shared: %s", (code) => {
    expect(check("shared/example", code)).toHaveLength(1);
  });
  it("bloquea features → app e imports privados entre features", () => {
    expect(
      check("features/docs/example", 'import("../../app/App");'),
    ).toHaveLength(1);
    expect(
      check(
        "features/docs/example",
        'import x from "../auth/SessionProvider";',
      ),
    ).toHaveLength(1);
  });
  it("permite solamente las excepciones públicas concretas", () => {
    expect(
      check("features/docs/example", 'import x from "../auth/public";'),
    ).toHaveLength(0);
    expect(
      check("features/accounts/example", 'import x from "../auth/public";'),
    ).toHaveLength(1);
    expect(
      check("app/example", 'import x from "../features/auth/api";'),
    ).toHaveLength(0);
  });
});
