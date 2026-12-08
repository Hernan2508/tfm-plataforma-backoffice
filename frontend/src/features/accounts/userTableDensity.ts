import { useLayoutEffect, useState } from "react";
export type UserTableDensity = "comfortable" | "compact";
const key = (userId: string) =>
  `bigic.table-density.v1:${encodeURIComponent(userId)}:users`;
function read(userId: string): UserTableDensity {
  try {
    return localStorage.getItem(key(userId)) === "compact"
      ? "compact"
      : "comfortable";
  } catch {
    return "comfortable";
  }
}
export function useUserTableDensity(userId: string) {
  const [state, setState] = useState(() => ({ userId, density: read(userId) }));
  useLayoutEffect(() => {
    setState((previous) =>
      previous.userId === userId ? previous : { userId, density: read(userId) },
    );
  }, [userId]);
  return {
    density:
      state.userId === userId
        ? state.density
        : ("comfortable" as UserTableDensity),
    change: (value: string) => {
      const density: UserTableDensity =
        value === "compact" ? "compact" : "comfortable";
      setState({ userId, density });
      try {
        localStorage.setItem(key(userId), density);
      } catch {
        /* Keep the selected density for this session. */
      }
    },
  };
}
