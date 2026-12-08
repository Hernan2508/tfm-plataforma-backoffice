import type { ReactNode } from "react";
import "./ActionBar.css";

/** Keeps related actions aligned without imposing their behavior or color. */
export function ActionBar({
  children,
  label = "Acciones",
  className = "",
}: {
  children: ReactNode;
  label?: string;
  className?: string;
}) {
  return (
    <div
      className={`ui-action-bar ${className}`}
      role="group"
      aria-label={label}
    >
      {children}
    </div>
  );
}
