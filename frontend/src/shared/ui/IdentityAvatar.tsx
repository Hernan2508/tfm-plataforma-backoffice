import { useState } from "react";
import "./IdentityAvatar.css";
export function privatePhotoSource(
  userId: string,
  photoUrl?: string | null,
  updatedAt?: string | null,
) {
  if (!photoUrl) return;
  try {
    const url = new URL(photoUrl, window.location.origin);
    if (
      url.origin !== window.location.origin ||
      url.pathname !== `/api/v1/users/${encodeURIComponent(userId)}/photo`
    )
      return;
    if (updatedAt) url.searchParams.set("v", updatedAt);
    return url.href;
  } catch {
    return;
  }
}
export function IdentityAvatar({
  name,
  userId = "",
  photoUrl,
  updatedAt,
}: {
  name: string;
  userId?: string;
  photoUrl?: string | null;
  updatedAt?: string | null;
}) {
  const [failed, setFailed] = useState<string>();
  const source = privatePhotoSource(userId, photoUrl, updatedAt);
  const parts = name.trim().split(/\s+/);
  const initials =
    (parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : "");
  return (
    <span className="avatar" aria-hidden="true">
      {source && source !== failed ? (
        <img
          key={source}
          src={source}
          alt=""
          onError={() => setFailed(source)}
        />
      ) : (
        initials.toUpperCase() || "U"
      )}
    </span>
  );
}
