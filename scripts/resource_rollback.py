"""Prepare and compare a rollback override; never changes container state."""

import argparse
import hashlib
import json
import re
import subprocess
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
ROLES = (
    "backend",
    "backend-private",
    "mail-worker",
    "platform-worker",
    "frontend",
    "frontend-private",
)
FRONTEND_ENV = {"VITE_API_PROXY_TARGET", "__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS"}


def docker(*arguments):
    result = subprocess.run(
        ["docker", *arguments], capture_output=True, text=True, check=False
    )
    if result.returncode:
        raise RuntimeError(
            "Docker read/config operation failed; captured output withheld."
        )
    return result.stdout


def environment(values):
    return dict(value.split("=", 1) for value in values or [])


def port_definitions(bindings):
    ports = []
    for target, hosts in (bindings or {}).items():
        number, protocol = target.split("/")
        for host in hosts or []:
            ports.append(
                {
                    "target": int(number),
                    "published": host["HostPort"],
                    "host_ip": host["HostIp"],
                    "protocol": protocol,
                }
            )
    return ports


def health_definition(health):
    result = {"test": health["Test"]}
    for original, compose in (
        ("Interval", "interval"),
        ("Timeout", "timeout"),
        ("StartPeriod", "start_period"),
        ("StartInterval", "start_interval"),
    ):
        if health.get(original):
            result[compose] = f"{health[original]}ns"
    if "Retries" in health:
        result["retries"] = health["Retries"]
    return result


def mount_signature(mounts):
    return sorted(
        (
            item["Type"],
            item.get("Name") or item["Source"],
            item["Destination"],
            item["RW"],
        )
        for item in mounts
        if item["Type"] != "tmpfs"
    )


def duration_ns(value):
    units = {
        "h": 3600000000000,
        "m": 60000000000,
        "s": 1000000000,
        "ms": 1000000,
        "us": 1000,
        "ns": 1,
    }
    return sum(
        float(number) * units[unit]
        for number, unit in re.findall(r"([0-9.]+)(ns|us|ms|s|m|h)", str(value))
    )


def normalized_mount_source(value):
    value = value.replace("\\", "/").rstrip("/").lower()
    if re.match(r"^[a-z]:/", value):
        value = "/run/desktop/mnt/host/" + value[0] + value[2:]
    return value


def effective_mounts(resolved, role):
    service = resolved["services"][role]
    mounts = []
    targets = []
    for volume in service.get("volumes", []):
        targets.append(volume["target"])
        if volume["type"] == "tmpfs":
            continue
        source = volume["source"]
        if volume["type"] == "volume":
            source = resolved["volumes"][source]["name"]
        mounts.append(
            (
                volume["type"],
                normalized_mount_source(source),
                volume["target"],
                not volume.get("read_only", False),
            )
        )
    for secret in service.get("secrets", []):
        target = secret.get("target", secret["source"])
        if not target.startswith("/"):
            target = "/run/secrets/" + target
        targets.append(target)
        source = resolved["secrets"][secret["source"]].get("file")
        if not source:
            raise RuntimeError("Only existing file-backed secrets can be compared.")
        mounts.append(("bind", normalized_mount_source(source), target, False))
    if len(targets) != len(set(targets)):
        raise RuntimeError(f"Duplicate effective volume/secret destination: {role}.")
    credentials = [
        mount for mount in mounts if mount[2] == "/run/secrets/gmail_app_password"
    ]
    if role == "mail-worker":
        if len(credentials) != 1 or credentials[0][3]:
            raise RuntimeError(
                "Mail worker requires exactly one original read-only credential destination."
            )
    elif credentials:
        raise RuntimeError(f"Credential exposed to another role: {role}.")
    return sorted(mounts)


def prepare(folder):
    plan_path = folder / "plan.json"
    plan = json.loads(plan_path.read_text(encoding="utf-8-sig"))
    before = json.loads(Path(plan["snapshot"]).read_text(encoding="utf-8-sig"))
    original = {}
    external_volumes = {}
    lines = [
        "# Original inspected runtime configuration; no resolved secrets.",
        "services:",
    ]
    for role in ROLES:
        matches = [
            item
            for item in before
            if item["project"] == plan["project"] and item["service"] == role
        ]
        if len(matches) != 1:
            raise RuntimeError("Expected one original role in before snapshot.")
        item = json.loads(docker("inspect", matches[0]["id"]))[0]
        if item["Image"] != matches[0]["image"]:
            raise RuntimeError("Original image changed after snapshot.")
        config, host = item["Config"], item["HostConfig"]
        definition = {
            "image": item["Image"],
            "read_only": host["ReadonlyRootfs"],
            "command": config["Cmd"],
            "entrypoint": config["Entrypoint"],
            "user": config["User"],
            "working_dir": config["WorkingDir"],
            "healthcheck": health_definition(config["Healthcheck"]),
            "tmpfs": [
                f"{path}:{options}" if options else path
                for path, options in (host.get("Tmpfs") or {}).items()
            ],
            "cap_add": host.get("CapAdd") or [],
            "cap_drop": host.get("CapDrop") or [],
            "security_opt": host.get("SecurityOpt") or [],
            "ports": port_definitions(host.get("PortBindings")),
        }
        volumes = []
        for mount in item["Mounts"]:
            if mount["Type"] == "tmpfs":
                continue
            volume = {
                "type": mount["Type"],
                "source": mount.get("Name") or mount["Source"],
                "target": mount["Destination"],
                "read_only": not mount["RW"],
            }
            if mount["Type"] == "volume":
                external_volumes[mount["Name"]] = {
                    "external": True,
                    "name": mount["Name"],
                }
            elif mount["Type"] == "bind":
                volume["bind"] = {"create_host_path": False}
            else:
                raise RuntimeError("Unexpected original mount type.")
            volumes.append(volume)
        definition["volumes"] = volumes
        # Original secret mount is represented by its exact inspected RO bind.
        # Remove inherited native secrets to prevent a duplicate destination.
        definition["secrets"] = []
        if role.startswith("frontend"):
            definition["environment"] = {
                key: value
                for key, value in environment(config["Env"]).items()
                if key in FRONTEND_ENV
            }
        elif "ACCESS_MAIL_LINK_ORIGIN" in environment(config["Env"]):
            origin = environment(config["Env"])["ACCESS_MAIL_LINK_ORIGIN"]
            parsed = urlsplit(origin)
            if origin and (
                parsed.scheme not in {"http", "https"}
                or not parsed.hostname
                or parsed.username
                or parsed.password
                or parsed.query
                or parsed.fragment
                or parsed.path not in {"", "/"}
            ):
                raise RuntimeError(
                    "Mail origin is not a public origin; refusing to persist it."
                )
            definition["environment"] = {"ACCESS_MAIL_LINK_ORIGIN": origin}
        if role == "backend-private":
            selected = {}
            original_env = environment(config["Env"])
            for key in (
                "ACCESS_PRIVATE_HTTPS_ORIGIN",
                "PUBLIC_BASE_URL",
                "DJANGO_CSRF_TRUSTED_ORIGINS",
            ):
                value = original_env.get(key, "")
                for public_origin in value.split(","):
                    parsed = urlsplit(public_origin)
                    if public_origin and (
                        parsed.scheme not in {"http", "https"}
                        or not parsed.hostname
                        or parsed.username
                        or parsed.password
                        or parsed.query
                        or parsed.fragment
                        or parsed.path not in {"", "/"}
                    ):
                        raise RuntimeError(
                            "Private API public origin has unexpected structure."
                        )
                selected[key] = value
            hosts = original_env.get("DJANGO_ALLOWED_HOSTS", "")
            if not re.fullmatch(r"[A-Za-z0-9.,:_-]*", hosts):
                raise RuntimeError("Private API host list has unexpected structure.")
            selected["DJANGO_ALLOWED_HOSTS"] = hosts
            definition.setdefault("environment", {}).update(selected)
        lines.append(f"  {role}:")
        for key, value in definition.items():
            override_keys = {
                "ports",
                "tmpfs",
                "cap_add",
                "cap_drop",
                "security_opt",
                "healthcheck",
                "volumes",
                "secrets",
            }
            if role.startswith("frontend"):
                override_keys.add("environment")
            tag = "!override " if key in override_keys else ""
            lines.append(f"    {key}: {tag}{json.dumps(value)}")
        # Retain no backend environment or account values in evidence.
        original[role] = {
            "id": item["Id"],
            "definition": definition,
            "mounts": mount_signature(item["Mounts"]),
        }
    if external_volumes:
        lines.append("volumes:")
        for name, definition in external_volumes.items():
            lines.append(f"  {name}: {json.dumps(definition)}")
    override = folder / "rollback-original.yaml"
    override.write_text("\n".join(lines) + "\n", encoding="utf-8")
    arguments = [
        "compose",
        "--project-directory",
        str(ROOT),
        "--project-name",
        plan["project"],
        "--env-file",
        str(ROOT / ".env"),
    ]
    for file in [*plan["historical_chain"], str(override)]:
        arguments.extend(["--file", file])
    arguments.extend(["--profile", "application", "--profile", "private"])
    # Sensitive resolved environment is used only in memory, never written or printed.
    resolved = json.loads(docker(*arguments, "config", "--format", "json"))
    checks = []
    for role, source in original.items():
        service = resolved["services"][role]
        current = json.loads(docker("inspect", source["id"]))[0]
        expected = source["definition"]
        for key in (
            "image",
            "read_only",
            "command",
            "entrypoint",
            "user",
            "working_dir",
            "cap_add",
            "cap_drop",
            "security_opt",
        ):
            default = [] if isinstance(expected[key], list) else ""
            if key == "read_only":
                default = False
            actual = service.get(key, default)
            if actual != expected[key]:
                raise RuntimeError(f"Rollback mismatch: {role}/{key}; values withheld.")
        # Compose canonicalizes durations and ports. Semantic health comparison uses ns.
        health = service.get("healthcheck") or {}
        expected_health = expected["healthcheck"]
        health_matches = health.get("test") == expected_health.get(
            "test"
        ) and health.get("retries", 0) == expected_health.get("retries", 0)
        health_matches = health_matches and all(
            duration_ns(health.get(key, "0s"))
            == duration_ns(expected_health.get(key, "0s"))
            for key in ("interval", "timeout", "start_period", "start_interval")
        )
        if not health_matches:
            raise RuntimeError(
                f"Rollback mismatch: {role}/healthcheck; values withheld."
            )
        image_defaults = json.loads(docker("image", "inspect", current["Image"]))[0][
            "Config"
        ]
        effective_env = environment(image_defaults.get("Env"))
        effective_env.update(service.get("environment") or {})
        if effective_env != environment(current["Config"]["Env"]):
            original_env = environment(current["Config"]["Env"])
            changed = sorted(
                key
                for key in effective_env.keys() | original_env.keys()
                if effective_env.get(key) != original_env.get(key)
            )
            raise RuntimeError(
                f"Rollback mismatch: {role}/environment keys {changed}; values withheld."
            )
        actual_ports = sorted(
            (
                int(p["target"]),
                str(p.get("published", "")),
                p.get("host_ip", ""),
                p.get("protocol", "tcp"),
            )
            for p in service.get("ports", [])
        )
        expected_ports = sorted(
            (p["target"], p["published"], p["host_ip"], p["protocol"])
            for p in expected["ports"]
        )
        if actual_ports != expected_ports:
            raise RuntimeError(f"Rollback mismatch: {role}/ports.")
        expected_tmpfs = sorted(expected["tmpfs"])
        if sorted(service.get("tmpfs") or []) != expected_tmpfs:
            raise RuntimeError(f"Rollback mismatch: {role}/tmpfs.")
        original_mounts = sorted(
            (kind, normalized_mount_source(path), target, writable)
            for kind, path, target, writable in source["mounts"]
        )
        if effective_mounts(resolved, role) != original_mounts:
            raise RuntimeError(f"Rollback mismatch: {role}/mounts; values withheld.")
        checks.append({"role": role, "original_id": source["id"], "status": "matched"})
    candidate_arguments = [
        "compose",
        "--project-directory",
        str(ROOT),
        "--project-name",
        plan["project"],
        "--env-file",
        str(ROOT / ".env"),
    ]
    for file in plan["candidate_chain"]:
        candidate_arguments.extend(["--file", file])
    for profile in ("application", "private", "daily", "legacy-frontend"):
        candidate_arguments.extend(["--profile", profile])
    candidate = json.loads(docker(*candidate_arguments, "config", "--format", "json"))
    for role in (*ROLES, "postgres", "redis", "mailpit"):
        candidate_mounts = effective_mounts(candidate, role)
        if role in original and not role.startswith("frontend"):
            original_mounts = sorted(
                (kind, normalized_mount_source(path), target, writable)
                for kind, path, target, writable in original[role]["mounts"]
            )
            if candidate_mounts != original_mounts:
                raise RuntimeError(f"Candidate effective mount mismatch: {role}.")
    protected_files = [*plan["historical_chain"], str(override), plan["snapshot"]]
    hashes = {
        file: hashlib.sha256(Path(file).read_bytes()).hexdigest()
        for file in protected_files
    }
    report = {
        "kind": "rollback-resolved-compose-vs-original-runtime",
        "status": "passed",
        "checks": checks,
        "compose_arguments": arguments,
        "protected_file_sha256": hashes,
        "runtime_changed": False,
        "secrets_persisted": False,
        "effective_volume_and_secret_destinations_unique": True,
        "candidate_effective_destinations_unique": True,
        "credential_only_mail_worker_single_readonly_original_mount": True,
    }
    (folder / "rollback-verification.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8"
    )
    print(str(folder / "rollback-verification.json"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    options = parser.parse_args()
    try:
        prepare(options.folder.resolve())
    except Exception as error:
        raise SystemExit(str(error)) from None
