import { ApiError } from "../../shared/api/accessClient";
export type InboxSignal = { cursor: string; reset: boolean };
export async function consumeNotificationStream(
  response: Response,
  changed: (value: InboxSignal) => void,
  revoked: () => void,
) {
  if (
    !response.headers.get("content-type")?.startsWith("text/event-stream") ||
    !response.body
  )
    throw new ApiError(503, "service_unavailable");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let buffer = "";
  let event = "";
  let data: string[] = [];
  const frame = () => {
    if (data.length) {
      let value: unknown;
      try {
        value = JSON.parse(data.join("\n"));
      } catch {
        throw new ApiError(400, "validation_error");
      }
      if (!value || typeof value !== "object" || Array.isArray(value))
        throw new ApiError(400, "validation_error");
      if (event === "inbox.changed") {
        const record = value as Partial<InboxSignal>;
        if (
          typeof record.cursor !== "string" ||
          !record.cursor.length ||
          record.cursor.length > 1024 ||
          typeof record.reset !== "boolean" ||
          Object.keys(value).some((key) => !["cursor", "reset"].includes(key))
        )
          throw new ApiError(400, "validation_error");
        changed({ cursor: record.cursor, reset: record.reset });
      } else if (event === "access.revoked") {
        if (Object.keys(value).length)
          throw new ApiError(400, "validation_error");
        revoked();
      }
    }
    event = "";
    data = [];
  };
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, end).replace(/\r$/, "");
        buffer = buffer.slice(end + 1);
        if (!line) frame();
        else if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:"))
          data.push(line.slice(5).replace(/^ /, ""));
        if (data.join("\n").length > 4096)
          throw new ApiError(400, "validation_error");
      }
      if (buffer.length > 8192) throw new ApiError(400, "validation_error");
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
