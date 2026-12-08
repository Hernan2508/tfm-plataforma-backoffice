import { useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import type { GridField } from "./gridTypes";
import {
  cleanLayout,
  defaultLayout,
  MAX_COLUMN_WIDTH,
  MIN_COLUMN_WIDTH,
  type SheetIdentity,
  type SheetLayout,
} from "./sheetPreferences";
export function useMasterSheetView(
  fields: GridField[],
  identity?: SheetIdentity,
) {
  const boundary = JSON.stringify([
    identity?.userId,
    identity?.masterId,
    identity?.authorization,
    identity?.context,
    identity?.schemaId,
    fields.map((field) => [field.id, field.retired]),
  ]);
  const current = useRef(boundary);
  const [stored, setStored] = useState(() => defaultLayout(fields));
  const layout =
    current.current === boundary
      ? cleanLayout(stored, fields)
      : defaultLayout(fields);
  useLayoutEffect(() => {
    if (current.current !== boundary) {
      current.current = boundary;
      setStored(defaultLayout(fields));
    }
  }, [boundary, fields]);
  function update(patch: Partial<SheetLayout>) {
    setStored((value) => cleanLayout({ ...value, ...patch }, fields));
  }
  function width(id: string) {
    return layout.widths[id] ?? 220;
  }
  function resize(id: string, size: number) {
    update({
      widths: {
        ...layout.widths,
        [id]: Math.max(
          MIN_COLUMN_WIDTH,
          Math.min(MAX_COLUMN_WIDTH, Math.round(size)),
        ),
      },
    });
  }
  function style(
    id: string,
    columns: GridField[],
    header = false,
    pins = layout.pinned,
  ): CSSProperties {
    const pinned = pins.includes(id);
    let left = 58;
    for (const field of columns) {
      if (field.id === id) break;
      if (pins.includes(field.id)) left += width(field.id);
    }
    return {
      width: width(id),
      minWidth: width(id),
      maxWidth: width(id),
      ...(pinned ? { position: "sticky", left, zIndex: header ? 4 : 2 } : {}),
    };
  }
  return {
    layout,
    update,
    apply: (value: SheetLayout) => setStored(cleanLayout(value, fields)),
    resize,
    width,
    style,
    identity,
  };
}
