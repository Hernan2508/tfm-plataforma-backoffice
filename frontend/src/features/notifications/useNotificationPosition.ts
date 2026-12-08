import {
  useLayoutEffect,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";

type PanelPosition = CSSProperties & { "--notification-arrow-left"?: string };
export function useNotificationPosition(
  open: boolean,
  trigger: RefObject<HTMLButtonElement | null>,
) {
  const [position, setPosition] = useState<PanelPosition>({});
  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(390, window.innerWidth - 32);
      const left = Math.max(
        16,
        Math.min(rect.right - width, window.innerWidth - width - 16),
      );
      setPosition({
        left,
        top: rect.bottom + 14,
        width,
        maxHeight: Math.max(120, window.innerHeight - rect.bottom - 30),
        "--notification-arrow-left": `${Math.max(16, Math.min(width - 16, rect.left + rect.width / 2 - left))}px`,
      });
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [open, trigger]);
  return position;
}
