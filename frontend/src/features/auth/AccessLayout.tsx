import { Outlet, useLocation } from "react-router";
import { Brand } from "../../shared/ui/Brand";
import { useSession } from "./SessionProvider";
import { AccessIcon } from "./AccessIcon";
import { Notice } from "../../shared/ui/feedback";
import { UiIcon } from "../../shared/ui/UiIcon";
import { ThemeButton } from "../../shared/theme/ThemeProvider";
import "./access.css";
import "./accessRequests.css";

export function AccessLayout() {
  const { pathname } = useLocation();
  const { me, logout, notice } = useSession();
  const invitation =
    pathname === "/invitations/accept" ||
    pathname === "/create-access" ||
    pathname === "/access-requests/confirm";
  const credentials = pathname === "/login" || pathname === "/password-reset";
  const request = pathname === "/create-access";
  const showCredit = !credentials && !request;
  const screenClasses = [
    "access-screen tw:text-access-ink",
    credentials || request ? "access-screen-motion" : "",
    pathname === "/password-reset" || request ? "access-screen-form" : "",
    credentials ? "access-screen-credentials" : "",
    pathname === "/login" ? "access-screen-login" : "",
    pathname === "/password-reset" ? "access-screen-recovery" : "",
    request ? "access-screen-request" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={screenClasses}>
      <div
        key={pathname}
        className="access-grid tw:grid tw:grid-cols-1 tw:gap-8 tw:items-stretch tw:md:grid-cols-2 tw:xl:gap-15"
      >
        <section
          className="access-story tw:flex tw:flex-col tw:overflow-hidden"
          aria-label="Acerca del acceso"
        >
          <p className="access-kicker">TU ESPACIO DE TRABAJO</p>
          <h2>
            Tus operaciones,
            <br />
            <span>en un solo lugar.</span>
          </h2>
          <p className="access-story-copy">
            Una plataforma para centralizar información, organizar procesos y
            gestionar tus operaciones con acceso seguro.
          </p>
          <div className="access-art" aria-hidden="true">
            <div className="access-art-orbit" />
            <div className="access-art-orbit inner" />
            <div className="access-art-core">
              <UiIcon name="catalog" />
            </div>
            <span className="access-art-dot first" />
            <span className="access-art-dot second" />
          </div>
          <div className="access-story-note tw:flex tw:items-start tw:gap-3.5">
            <span className="access-story-note-icon">
              <AccessIcon kind="user" />
            </span>
            <div>
              <strong>
                {invitation
                  ? "Empieza con una invitación"
                  : "Un acceso, una identidad"}
              </strong>
              <p>
                {invitation
                  ? "El administrador crea tu cuenta. Tú eliges la contraseña desde el enlace que recibes."
                  : "Tu cuenta es personal. Los permisos determinan qué puedes consultar y administrar."}
              </p>
            </div>
          </div>
        </section>
        <section className="access-form-column tw:flex tw:flex-col tw:items-center">
          <div className="access-panel">
            <div className="access-panel-brand">
              <Brand />
              <div className="access-panel-controls">
                <ThemeButton />
              </div>
              {me && (
                <button
                  className="access-quiet-button"
                  onClick={() => void logout()}
                >
                  Cerrar sesión
                </button>
              )}
            </div>
            <Notice message={notice} />
            <div className="access-panel-content">
              <Outlet />
            </div>
            {showCredit && (
              <p className="access-credit">
                Desarrollado por el equipo de BIGIC
              </p>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
