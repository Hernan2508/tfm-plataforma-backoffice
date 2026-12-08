import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { SectionHeading } from "../../shared/ui/SectionHeading";
import { UiIcon } from "../../shared/ui/UiIcon";
import { IdentityAvatar } from "../../shared/ui/IdentityAvatar";
import { api, ApiError, errorOf } from "../../shared/api/accessClient";
import { profileApi } from "./api";
import type { Profile } from "./model";
import { cropPhoto, defaultPhotoCrop } from "./photoCrop";
import "../../shared/ui/ConfigurationActions.css";
export function ProfilePhoto({
  profile,
  onSaved,
}: {
  profile: Profile;
  onSaved: (
    profile: Profile,
    operation: "photo" | "photoRemoved",
  ) => Promise<void>;
}) {
  const [file, setFile] = useState<File>();
  const [crop, setCrop] = useState(defaultPhotoCrop);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<{ file: File; url: string }>();
  const live = useRef(true);
  const input = useRef<HTMLInputElement>(null);
  const notice = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    if (!file) {
      setPreview(undefined);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview({ file, url });
    return () => URL.revokeObjectURL(url);
  }, [file]);
  async function upload(event: FormEvent) {
    event.preventDefault();
    if (!file || busy) return;
    if (
      file.size === 0 ||
      file.size > 2 * 1024 * 1024 ||
      (file.type && !["image/jpeg", "image/png"].includes(file.type))
    ) {
      setError("Elige una foto JPG o PNG de hasta 2 MiB.");
      notice.current?.focus();
      return;
    }
    setBusy(true);
    setError("");
    const generation = api.sessionGeneration();
    const current = () =>
      live.current && generation === api.sessionGeneration();
    try {
      const prepared = await cropPhoto(file, crop);
      if (!current()) return;
      const saved = await profileApi.uploadPhoto(prepared);
      if (!current()) return;
      setFile(undefined);
      if (input.current) input.current.value = "";
      try {
        await onSaved(saved, "photo");
      } catch {
        if (current())
          setError(
            "La foto se guardó, pero no pudimos actualizar la vista. Recarga; no repitas la operación.",
          );
      }
    } catch (error) {
      if (current()) {
        setError(
          error instanceof ApiError && error.fields.photo
            ? error.fields.photo.join(" ")
            : errorOf(error),
        );
      }
    } finally {
      if (current()) {
        setBusy(false);
        notice.current?.focus();
      }
    }
  }
  async function remove() {
    if (busy) return;
    setBusy(true);
    setError("");
    const generation = api.sessionGeneration();
    const current = () =>
      live.current && generation === api.sessionGeneration();
    try {
      await profileApi.deletePhoto();
      if (!current()) return;
      try {
        await onSaved(
          { ...profile, photo_url: null, photo_updated_at: null },
          "photoRemoved",
        );
      } catch {
        if (current())
          setError(
            "La foto se quitó, pero no pudimos actualizar la vista. Recarga; no repitas la operación.",
          );
      }
    } catch (error) {
      if (current()) setError(errorOf(error));
    } finally {
      if (current()) {
        setBusy(false);
        notice.current?.focus();
      }
    }
  }
  return (
    <section className="card">
      <SectionHeading
        icon="user"
        title="Foto de perfil"
        detail="Es opcional. Elige JPG o PNG de hasta 2 MiB, 4096 px por lado y 8 megapíxeles."
      />
      <form onSubmit={upload} aria-busy={busy}>
        <fieldset disabled={busy}>
          {profile.photo_url && (
            <div className="profile-photo-current">
              <IdentityAvatar
                userId={profile.id}
                name={profile.display_name}
                photoUrl={profile.photo_url}
                updatedAt={profile.photo_updated_at}
              />
              <div>
                <strong>Foto de perfil actual</strong>
                <small>Imagen normalizada sin metadatos personales.</small>
              </div>
              <button
                type="button"
                className="secondary profile-photo-delete"
                onClick={() => void remove()}
              >
                <UiIcon name="trash" />
                Eliminar foto
              </button>
            </div>
          )}
          <div className="field">
            <label htmlFor={id}>Elegir foto</label>
            <div className="photo-file-control">
              <input
                className="photo-file-input"
                ref={input}
                id={id}
                type="file"
                accept="image/jpeg,image/png"
                onChange={(event) => {
                  setFile(event.target.files?.[0]);
                  setCrop({ ...defaultPhotoCrop });
                  setError("");
                }}
                aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`}
                aria-invalid={error ? true : undefined}
              />
              <span className="photo-file-button" aria-hidden="true">
                <UiIcon name="user" />
                Seleccionar archivo
              </span>
              <span className="photo-file-name" aria-hidden="true">
                {file?.name ?? "Ningún archivo seleccionado"}
              </span>
            </div>
            <small id={`${id}-hint`}>
              Ajusta el encuadre antes de guardar. El servidor valida y
              normaliza la foto sin metadatos personales.
            </small>
          </div>
          {preview?.file === file && preview && (
            <figure className="profile-photo-preview">
              <div className="profile-photo-crop-window">
                <img
                  src={preview.url}
                  alt="Vista previa circular del recorte de tu foto"
                  style={{
                    objectPosition: `${crop.x}% ${crop.y}%`,
                    transform: `scale(${crop.zoom})`,
                    transformOrigin: `${crop.x}% ${crop.y}%`,
                  }}
                />
              </div>
              <figcaption>
                Vista previa circular. Tu foto actual se conserva hasta guardar.
              </figcaption>
              <div className="profile-photo-crop-controls">
                <label htmlFor={`${id}-zoom`}>
                  Acercamiento
                  <input
                    id={`${id}-zoom`}
                    type="range"
                    min="1"
                    max="3"
                    step="0.05"
                    value={crop.zoom}
                    onChange={(event) =>
                      setCrop({ ...crop, zoom: Number(event.target.value) })
                    }
                  />
                </label>
                <label htmlFor={`${id}-x`}>
                  Posición horizontal
                  <input
                    id={`${id}-x`}
                    type="range"
                    min="0"
                    max="100"
                    value={crop.x}
                    onChange={(event) =>
                      setCrop({ ...crop, x: Number(event.target.value) })
                    }
                  />
                </label>
                <label htmlFor={`${id}-y`}>
                  Posición vertical
                  <input
                    id={`${id}-y`}
                    type="range"
                    min="0"
                    max="100"
                    value={crop.y}
                    onChange={(event) =>
                      setCrop({ ...crop, y: Number(event.target.value) })
                    }
                  />
                </label>
                <button
                  type="button"
                  className="secondary configuration-action"
                  onClick={() => setCrop({ ...defaultPhotoCrop })}
                >
                  <UiIcon name="settings" />
                  Restablecer encuadre
                </button>
              </div>
            </figure>
          )}
          <div className="profile-photo-actions">
            <button
              className="configuration-action"
              disabled={!file}
              type="submit"
            >
              <UiIcon name="check" />
              {busy ? "Guardando…" : "Guardar foto"}
            </button>
            {file && (
              <button
                type="button"
                className="secondary configuration-action"
                onClick={() => {
                  setFile(undefined);
                  if (input.current) input.current.value = "";
                  setError("");
                }}
              >
                <UiIcon name="close" />
                Cancelar selección
              </button>
            )}
          </div>
        </fieldset>
        <div className="profile-feedback" ref={notice} tabIndex={-1}>
          {error && (
            <p id={`${id}-error`} className="field-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </form>
    </section>
  );
}
