import { useEffect, useRef, useState } from "react";

// One timer for the visible Home page; no background polling or page reload.
export function useHomeRefresh(refresh?: () => void) {
  const callback = useRef(refresh);
  const enabled = !!refresh;
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    callback.current = refresh;
  }, [refresh]);
  useEffect(() => {
    if (!enabled) return;
    let last = Date.now();
    const update = () => {
      if (
        document.visibilityState === "hidden" ||
        navigator.onLine === false ||
        Date.now() - last < 30000
      )
        return;
      last = Date.now();
      callback.current?.();
      setRevision((value) => value + 1);
    };
    const timer = window.setInterval(update, 60000);
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", update);
    window.addEventListener("online", update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
      window.removeEventListener("online", update);
    };
  }, [enabled]);
  return revision;
}
