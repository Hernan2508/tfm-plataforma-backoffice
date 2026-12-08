import json
from pathlib import Path

from django.core.exceptions import ImproperlyConfigured


def load_policy(path):
    try:
        raw = json.loads(Path(path).read_text(encoding="utf-8-sig"))
        if raw["environment"] != "local-synthetic-only" or raw["schema_version"] != "0.1.0":
            raise ValueError("environment/version")
        p = raw["pending_decisions"]
        config = p["ACC-PEN-004"].copy()
        config["invitation_ttl_seconds"] = p["ACC-PEN-001"]["invitation_ttl_seconds"]
        config["capabilities"] = p["ACC-PEN-002"]["capabilities"]
        config["scopes"] = p["ACC-PEN-002"]["scopes"]
        for key in (
            "session_idle_seconds",
            "session_absolute_seconds",
            "remember_session_seconds",
            "reset_ttl_seconds",
            "invitation_ttl_seconds",
            "password_min_length",
            "password_max_length",
        ):
            if type(config[key]) is not int or config[key] <= 0:
                raise ValueError(key)
        if config["password_min_length"] > config["password_max_length"]:
            raise ValueError("password lengths")
        if (
            not config["session_idle_seconds"]
            <= config["session_absolute_seconds"]
            <= config["remember_session_seconds"]
        ):
            raise ValueError("session lifetimes")
        if config["mandatory_composition"] is not True or config["periodic_rotation"] is not False:
            raise ValueError("unsupported password policy")
        if set(config["password_validators"]) != {
            "longitud",
            "contraseñas comunes Django",
            "similitud atributos Django",
            "mayúscula, número y carácter especial",
        }:
            raise ValueError("unsupported validators")
        for name in ("login", "reset_request", "invitation_resend", "token_confirm"):
            limit = config["rate_limits"][name]
            for key in ("origin_attempts", "window_seconds"):
                if type(limit[key]) is not int or limit[key] <= 0:
                    raise ValueError(name)
            if name != "token_confirm" and (
                type(limit["account_attempts"]) is not int or limit["account_attempts"] <= 0
            ):
                raise ValueError(name)
        if (
            not config["scopes"]
            or not config["capabilities"]
            or len(set(config["capabilities"])) != len(config["capabilities"])
        ):
            raise ValueError("catalogs")
        if not all(isinstance(x, str) and x for x in config["scopes"] + config["capabilities"]):
            raise ValueError("catalog values")
        # Fail rather than silently ignore a policy change requiring implementation.
        if (
            p["ACC-PEN-005"]["ordinary_email_update"]
            or not p["ACC-PEN-002"]["last_administrator_protection"]
        ):
            raise ValueError("unsupported safety policy")
        if not all(
            p["ACC-PEN-003"][k]
            for k in (
                "password_change_revokes_all_sessions",
                "password_reset_revokes_all_sessions",
                "invalidate_pending_links",
            )
        ):
            raise ValueError("revocation policy")
        if (
            not p["ACC-PEN-006"]["simultaneous_sessions"]
            or p["ACC-PEN-006"]["max_sessions"] is not None
        ):
            raise ValueError("unsupported session policy")
        return config
    except (OSError, KeyError, TypeError, ValueError) as exc:
        raise ImproperlyConfigured(
            "ACCESS_POLICY_PATH contiene una política local inválida o no soportada"
        ) from exc
