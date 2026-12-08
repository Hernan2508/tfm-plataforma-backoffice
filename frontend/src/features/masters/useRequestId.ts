import { useRef } from "react";
export function useRequestId() {
  const request = useRef<{ key: string; id: string } | undefined>(undefined);
  return (key: string) => {
    if (request.current?.key !== key)
      request.current = { key, id: crypto.randomUUID() };
    return request.current.id;
  };
}
