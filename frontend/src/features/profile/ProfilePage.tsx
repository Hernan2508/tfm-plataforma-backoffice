import { useProfileNotifications } from "../notifications/public";
import { api } from "../../shared/api/accessClient";
import { useEffect, useState } from "react";
import { useAuthenticatedSession } from "../auth/public";

import { PageHeading, LoadState } from "../../shared/ui/feedback";

import { useLoad } from "../../shared/hooks/useLoad";
import { profileApi } from "./api";
import type { Profile } from "./model";
import { ProfileEditor } from "./ProfileEditor";
import { ProfilePhoto } from "./ProfilePhoto";

import "./profile.css";

export function ProfilePage({
  timeZone = "America/Lima",
}: {
  timeZone?: string;
}) {
  const { me, refresh } = useAuthenticatedSession();
  const { refreshAfterOperation } = useProfileNotifications();
  const [feedback, setFeedback] = useState("");
  const loaded = useLoad(JSON.stringify(["profile", me.user.id]), (signal) =>
    profileApi.get(signal),
  );
  const [saved, setSaved] = useState<{ actor: string; profile: Profile }>();
  const profile =
    saved?.actor === me.user.id
      ? saved.profile
      : loaded.data?.id === me.user.id
        ? loaded.data
        : undefined;
  useEffect(() => {
    if (loaded.data && loaded.data.id !== me.user.id)
      void refresh().catch(() =>
        setFeedback(
          "No pudimos actualizar tu identidad. Vuelve a iniciar sesión.",
        ),
      );
  }, [loaded.data, me.user.id, refresh]);
  async function onSaved(
    value: Profile,
    operation: "data" | "photo" | "photoRemoved" = "data",
  ) {
    const generation = api.sessionGeneration();
    if (value.id === me.user.id)
      setSaved((previous) => {
        const latest =
          previous?.actor === me.user.id
            ? previous.profile
            : (profile ?? value);
        const fields =
          operation === "data"
            ? {
                first_name: value.first_name,
                last_name: value.last_name,
                display_name: value.display_name,
                age: value.age,
                city: value.city,
                phone: value.phone,
                extension: value.extension,
                job_title: value.job_title,
                updated_at: value.updated_at,
              }
            : {
                photo_url: value.photo_url,
                photo_updated_at: value.photo_updated_at,
              };
        return { actor: me.user.id, profile: { ...latest, ...fields } };
      });
    setFeedback("");
    const message =
      operation === "photo"
        ? "Foto guardada."
        : operation === "photoRemoved"
          ? "Foto retirada."
          : "Perfil guardado.";
    const results = await Promise.allSettled([
      refresh(),
      refreshAfterOperation(message),
    ]);
    if (
      generation === api.sessionGeneration() &&
      results.some((result) => result.status === "rejected")
    )
      setFeedback(
        `${operation === "photo" ? "La foto se guardó" : operation === "photoRemoved" ? "La foto se retiró" : "Los datos se guardaron"}, pero no pudimos actualizar ${results[0].status === "rejected" ? "la cabecera" : "las notificaciones"}. Recarga la vista; no repitas la operación.`,
      );
  }
  return (
    <div className="profile-page">
      <PageHeading
        title="Mi perfil"
        detail="Tus datos personales y tu fotografía."
      />
      <LoadState busy={loaded.busy} error={loaded.error} />
      <div className="profile-feedback" role="status">
        {feedback}
      </div>
      {profile && (
        <div className="profile-main-grid">
          <ProfileEditor
            key={profile.id}
            profile={profile}
            onSaved={onSaved}
            timeZone={timeZone}
          />
          <ProfilePhoto profile={profile} onSaved={onSaved} />
        </div>
      )}
    </div>
  );
}
