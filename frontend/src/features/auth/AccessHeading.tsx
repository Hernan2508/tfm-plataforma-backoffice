import { Link } from "react-router";
import { AccessIcon } from "./AccessIcon";

export function AccessHeading({
  kind,
  eyebrow,
  title,
  description,
}: {
  kind: "login" | "mail" | "key" | "user";
  eyebrow?: string;
  title: string;
  description: string;
}) {
  return (
    <div className="access-heading">
      {eyebrow ? (
        <>
          <p className="access-eyebrow">
            <span className="access-page-icon">
              <AccessIcon kind={kind} />
            </span>
            {eyebrow}
          </p>
          <h1 tabIndex={-1}>{title}</h1>
        </>
      ) : (
        <div className="access-title-row">
          <span className="access-title-icon">
            <AccessIcon kind={kind} />
          </span>
          <h1 tabIndex={-1}>{title}</h1>
        </div>
      )}
      <p className="access-description tw:text-access-muted">{description}</p>
    </div>
  );
}

export function AccessBackLink() {
  return (
    <Link className="access-back-link" to="/login">
      <AccessIcon kind="back" />
      Volver al acceso
    </Link>
  );
}
