import { useRef } from "react";
import { MAX_COLUMN_WIDTH, MIN_COLUMN_WIDTH } from "./sheetPreferences";
export function MasterColumnResize({
  label,
  width,
  disabled,
  onResize,
}: {
  label: string;
  width: number;
  disabled: boolean;
  onResize: (width: number) => void;
}) {
  const drag = useRef<{ x: number; width: number } | undefined>(undefined);
  return (
    <span
      className="master-column-resize"
      role="separator"
      aria-label={`Ancho de ${label}`}
      aria-orientation="vertical"
      aria-valuemin={MIN_COLUMN_WIDTH}
      aria-valuemax={MAX_COLUMN_WIDTH}
      aria-valuenow={width}
      aria-disabled={disabled}
      tabIndex={disabled ? -1 : 0}
      onPointerDown={(event) => {
        if (disabled) return;
        event.preventDefault();
        drag.current = { x: event.clientX, width };
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (drag.current && !disabled)
          onResize(drag.current.width + event.clientX - drag.current.x);
      }}
      onPointerUp={(event) => {
        drag.current = undefined;
        if (event.currentTarget.hasPointerCapture?.(event.pointerId))
          event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onPointerCancel={() => {
        drag.current = undefined;
      }}
      onKeyDown={(event) => {
        if (disabled) return;
        const next =
          event.key === "ArrowLeft"
            ? width - 16
            : event.key === "ArrowRight"
              ? width + 16
              : event.key === "Home"
                ? MIN_COLUMN_WIDTH
                : event.key === "End"
                  ? MAX_COLUMN_WIDTH
                  : undefined;
        if (next !== undefined) {
          event.preventDefault();
          onResize(next);
        }
      }}
    />
  );
}
