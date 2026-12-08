import { expect, it } from "vitest";
import { notificationTarget } from "./notificationTarget";
it("admite perfil y versiones UUID locales y rechaza destinos ajenos o mal formados", () => {
  const path =
    "/masters/10000000-0000-4000-8000-000000000001/versions/60000000-0000-4000-8000-000000000001";
  expect(notificationTarget("/profile")).toBe("/profile");
  expect(notificationTarget("/users")).toBeUndefined();
  expect(notificationTarget("/users", true)).toBe("/users");
  expect(notificationTarget("/users?tab=access-requests")).toBeUndefined();
  expect(notificationTarget("/users?tab=access-requests", true)).toBe(
    "/users?tab=access-requests",
  );
  expect(
    notificationTarget("/users?tab=access-requests&person=other", true),
  ).toBeUndefined();
  expect(notificationTarget("/users?person=arbitrary", true)).toBeUndefined();
  expect(notificationTarget(path)).toBe(path);
  for (const invalid of [
    "https://example.test",
    "//example.test",
    "javascript:alert(1)",
    "/masters/no-uuid/versions/no-uuid",
    {},
    null,
    undefined,
  ])
    expect(notificationTarget(invalid)).toBeUndefined();
});
