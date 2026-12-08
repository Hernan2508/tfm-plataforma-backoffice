import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { UiIcon } from "../ui/UiIcon";
import { Tooltip } from "../ui/Tooltip";

type Theme = "light" | "dark";
export const THEME_KEY = "bigic-theme";
function savedTheme(): Theme | undefined {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return value === "light" || value === "dark" ? value : undefined;
  } catch {
    return undefined;
  }
}
const ThemeContext = createContext<{ theme: Theme; toggle: () => void } | null>(
  null,
);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const preference = useRef(savedTheme());
  const [theme, setTheme] = useState<Theme>(
    () =>
      preference.current ??
      (window.matchMedia?.("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"),
  );
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
  }, [theme]);
  useLayoutEffect(() => {
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    const system = () => {
      if (!preference.current) setTheme(media?.matches ? "dark" : "light");
    };
    const storage = (event: StorageEvent) => {
      if (event.key === THEME_KEY || event.key === null) {
        preference.current = savedTheme();
        setTheme(preference.current ?? (media?.matches ? "dark" : "light"));
      }
    };
    media?.addEventListener("change", system);
    window.addEventListener("storage", storage);
    return () => {
      media?.removeEventListener("change", system);
      window.removeEventListener("storage", storage);
    };
  }, []);
  function toggle() {
    const next = theme === "light" ? "dark" : "light";
    preference.current = next;
    setTheme(next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      /* The in-memory preference remains usable when storage is unavailable. */
    }
  }
  return (
    <ThemeContext.Provider value={{ theme, toggle }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function ThemeButton({
  workspace = false,
}: { workspace?: boolean } = {}) {
  const state = useContext(ThemeContext);
  if (!state) throw new Error("ThemeProvider requerido");
  const button = (
    <button
      className="shell-icon-button theme-button"
      type="button"
      aria-label={
        state.theme === "light" ? "Activar tema oscuro" : "Activar tema claro"
      }
      aria-pressed={state.theme === "dark"}
      onClick={state.toggle}
    >
      <UiIcon
        key={workspace ? state.theme : undefined}
        name={state.theme === "light" ? "moon" : "sun"}
      />
    </button>
  );
  return workspace ? (
    <Tooltip
      text={
        state.theme === "light"
          ? "Cambiar a tema oscuro"
          : "Cambiar a tema claro"
      }
    >
      {button}
    </Tooltip>
  ) : (
    button
  );
}
