import { useLayoutEffect, useSyncExternalStore } from "react";
import { useLocation } from "react-router";

export function takeLinkToken(
  location: Pick<Location, "hash" | "pathname" | "search">,
  history: Pick<History, "replaceState"> & Partial<Pick<History, "state">>,
) {
  const token = new URLSearchParams(location.hash.slice(1)).get("token") ?? "";
  if (location.hash)
    history.replaceState(
      history.state,
      "",
      location.pathname + location.search,
    );

  return token;
}

let linkToken = "";
let linkPath = "";
const listeners = new Set<() => void>();
const linkPaths = [
  "/invitations/accept",
  "/password-reset/confirm",
  "/access-requests/confirm",
];

export function captureLinkToken() {
  if (new URLSearchParams(window.location.hash.slice(1)).has("token")) {
    linkPath = window.location.pathname;
    const captured = takeLinkToken(window.location, window.history);
    linkToken = linkPaths.includes(linkPath) ? captured : "";
    listeners.forEach((listener) => listener());
  }
}

export function getLinkToken() {
  return window.location.pathname === linkPath ? linkToken : "";
}

export function clearLinkToken(path?: string) {
  if (path && path !== linkPath) return;
  linkToken = "";
  linkPath = "";
  listeners.forEach((listener) => listener());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("hashchange", captureLinkToken);
  window.addEventListener("popstate", captureLinkToken);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("hashchange", captureLinkToken);
    window.removeEventListener("popstate", captureLinkToken);
  };
}

export function useLinkToken() {
  const { pathname, hash } = useLocation();
  const token = useSyncExternalStore(subscribe, getLinkToken);
  useLayoutEffect(() => {
    captureLinkToken();
  }, [pathname, hash]);
  return token;
}
