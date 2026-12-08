import { useEffect, useState } from "react";
import type { Me } from "../../shared/api/accessClient";

export function SessionExpiryNotice({ session }: { session: Me["session"] }) {
  const [tick, setTick] = useState(0);
  const deadline = Math.min(
    Date.parse(session.idle_expires_at),
    Date.parse(session.absolute_expires_at),
  );
  useEffect(() => {
    const remaining = deadline - Date.now() - 120_000;
    if (!Number.isFinite(deadline) || remaining <= 0) return;
    const timer = window.setTimeout(
      () => setTick((value) => value + 1),
      Math.min(2_147_483_647, Math.max(1, remaining)),
    );
    return () => window.clearTimeout(timer);
  }, [deadline, tick]);
  if (!Number.isFinite(deadline) || deadline - Date.now() > 120_000)
    return null;
  return (
    <aside className="notice session-expiry-notice" role="status">
      Tu sesión puede finalizar en breve según la vigencia informada por el
      servidor. Guarda tus cambios pendientes. La plataforma no conserva
      contraseñas ni recupera automáticamente formularios al volver a entrar.
    </aside>
  );
}
