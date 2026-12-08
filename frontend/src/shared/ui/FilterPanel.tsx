import { useState, type ReactNode } from "react";
import { UiIcon } from "./UiIcon";
import "./TablePresentation.css";
export function FilterPanel({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  return (
    <details
      className="presentation-filters"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary
        onClick={(event) => {
          event.preventDefault();
          setOpen((value) => !value);
        }}
      >
        <UiIcon name="filter" />
        {label}
      </summary>
      <div hidden={!open}>{children}</div>
    </details>
  );
}
