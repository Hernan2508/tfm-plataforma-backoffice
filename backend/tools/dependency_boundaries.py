"""Small AST guard for the existing access application, without importing its code."""

import ast
from pathlib import Path

HTTP_MODULES = {
    "access.api",
    "workloads.api",
    "workloads.batch_api",
    "workloads.urls",
    "access.access_request_api",
    "access.access_management_api",
    "access.team_api",
    "access.configuration_detail_api",
    "access.urls",
    "access.contracts",
    "access.http_helpers",
    "access.representations",
    "access.middleware",
    "access.profile_api",
    "access.activity_api",
    "access.photo_uploads",
    "notifications.api",
    "notifications.urls",
    "notifications.representations",
    "maestras.api",
    "maestras.increment_api",
    "maestras.read_api",
    "maestras.read_query_api",
    "maestras.source_api",
    "maestras.batch_api",
    "maestras.responsibility_api",
    "maestras.comparison_api",
    "maestras.home_api",
    "maestras.impact_api",
    "maestras.write_api",
    "maestras.csv_preparation_api",
    "maestras.urls",
    "maestras.representations",
    "maestras.middleware",
    "django.http",
    "django.views",
    "rest_framework.request",
    "rest_framework.response",
    "rest_framework.views",
    "rest_framework.viewsets",
}
DOMAIN_MODULES = {
    "queries",
    "parser",
    "models",
    "authorization",
    "tokens",
    "audit",
    "context",
    "session_limits",
    "session_recognition",
    "session_queries",
    "quality_rules",
    "conflict_queries",
    "import_diagnostics",
    "job_visibility",
    "scheduling",
    "resources",
    "access_management_rules",
    "access_options",
    "permission_catalog",
    "area_access_rules",
    "invitation_rules",
    "access_request_models",
    "access_request_rules",
    "access_request_notices",
    "access_request_queries",
    "access_request_services",
    "access_request_mail",
    "mail_attempts",
    "invitation_queries",
    "access_management_queries",
    "configuration_queries",
    "configuration_detail_queries",
    "configuration_policy",
    "validation",
    "mail",
    "mail_content",
    "mail_transports",
    "profile_queries",
    "profile_photos",
    "activity_queries",
    "files",
    "source_storage",
    "source_queries",
    "batch_rules",
    "row_filters",
    "row_projection",
    "read_query_input",
    "read_query_rules",
    "read_query_database",
    "read_query_context",
    "comparison_queries",
    "home_queries",
    "impact_queries",
    "field_metadata",
    "events",
    "job_operations",
    "outbox",
    "changes",
    "preferences",
    "groups",
    "streams",
    "services",
}
HTTP_ATTRIBUTES = {
    "GET",
    "POST",
    "META",
    "COOKIES",
    "body",
    "session",
    "access_session",
    "audit_account",
}

NOTIFICATION_ACCESS_INTERFACES = {
    "access_request_notices",
    "clock",
    "context",
    "errors",
    "validation",
    "authorization",
    "queries",
    "session_queries",
}
MASTER_ACCESS_INTERFACES = {
    "clock",
    "context",
    "errors",
    "validation",
    "authorization",
    "queries",
    "audit",
    "resource_services",
}
PUBLIC_NOTICE_SERVICES = {
    "publish_access_request_notice",
    "publish_profile_notice",
    "publish_invitation_notice",
    "publish_master_notice",
    "mark_read",
    "mark_all_read",
}


def cross_module_violations(source, module):
    """Permit publication via services; keep each application's ORM private."""
    findings = []
    for node in ast.walk(ast.parse(source)):
        if module.startswith("notifications."):
            if (
                isinstance(node, ast.ImportFrom)
                and node.module == "maestras.public"
                and any(
                    item.name
                    not in {
                        "publication_notice_contexts",
                        "publication_notice_recipients",
                        "publication_notice_period_expression",
                    }
                    for item in node.names
                )
            ):
                findings.append(
                    (
                        node.lineno,
                        "Notifications may read only explicit publication notice interfaces from Maestras",
                    )
                )
            if isinstance(node, ast.Import) and any(
                item.name.startswith("maestras") for item in node.names
            ):
                findings.append(
                    (node.lineno, "Notifications must import the explicit publication query")
                )
            if isinstance(node, ast.ImportFrom) and node.module == "maestras":
                findings.append(
                    (node.lineno, "Notifications must import the explicit publication query")
                )
        if (
            module.startswith("access.")
            and isinstance(node, ast.ImportFrom)
            and node.module == "notifications.services"
            and any(item.name not in PUBLIC_NOTICE_SERVICES for item in node.names)
        ):
            findings.append((node.lineno, "Access may import only public notification services"))
        if module.startswith("operations.") and isinstance(node, ast.ImportFrom):
            if (
                node.module
                and node.module.startswith("maestras.")
                and node.module != "maestras.public"
            ):
                findings.append((node.lineno, "Operations must use Maestras public boundary"))
            if node.module == "access.models":
                findings.append((node.lineno, "Operations must use Access public queries"))
        imports = []
        if isinstance(node, ast.Import):
            imports = [item.name for item in node.names]
        elif isinstance(node, ast.ImportFrom) and not node.level:
            prefix = node.module or ""
            imports = (
                [prefix]
                if prefix not in {"access", "notifications", "maestras"}
                else [prefix + "." + item.name for item in node.names]
            )
        for name in imports:
            if (
                module.startswith("workloads.")
                and name.startswith("access.")
                and name.split(".")[1] not in {"context", "errors", "audit"}
            ):
                findings.append(
                    (node.lineno, "Workloads must use explicit Access context and audit interfaces")
                )
            if module.startswith("maestras."):
                if (
                    name.startswith("access.")
                    and name.split(".")[1] not in MASTER_ACCESS_INTERFACES
                ):
                    findings.append((node.lineno, "Maestras must use explicit access interfaces"))
                if name.startswith("notifications.") and name != "notifications.services":
                    findings.append((node.lineno, "Maestras must use public notification services"))
            if (
                module.startswith(("access.", "notifications.", "workloads."))
                and name.startswith("maestras.")
                and name != "maestras.public"
            ):
                findings.append((node.lineno, "Other domains must use maestras.public"))
            if module.startswith("access.") and name.startswith("notifications."):
                if name != "notifications.services":
                    findings.append(
                        (node.lineno, "Access must use notifications.services, not its internals")
                    )
            if module.startswith("notifications.") and name.startswith("access."):
                parts = name.split(".")
                if parts[1] not in NOTIFICATION_ACCESS_INTERFACES:
                    findings.append(
                        (node.lineno, "Notifications must use explicit access interfaces")
                    )
    return findings


def protected_module(path):
    # Session services deliberately adapt Django's web session; this is the sole exception.
    return path.stem in DOMAIN_MODULES or (
        path.stem.endswith("_services") and path.stem != "session_services"
    )


def violations(source, module="access.account_services"):
    """Return line/reason pairs; never execute input or print source content."""
    tree = ast.parse(source)
    aliases = {}
    findings = []
    request_names = {"request", "http_request"}

    def forbidden(name):
        return any(name == item or name.startswith(item + ".") for item in HTTP_MODULES)

    def full_name(node):
        if isinstance(node, ast.Name):
            return aliases.get(node.id, node.id)
        if isinstance(node, ast.Attribute):
            return full_name(node.value) + "." + node.attr
        return ""

    for node in ast.walk(tree):
        names = []
        if isinstance(node, ast.Import):
            for item in node.names:
                aliases[item.asname or item.name.split(".")[0]] = (
                    item.name if item.asname else item.name.split(".")[0]
                )
                names.append(item.name)
        elif isinstance(node, ast.ImportFrom):
            prefix = node.module or ""
            if node.level:
                package = module.split(".")[: -node.level]
                prefix = ".".join([*package, prefix]).rstrip(".")
            for item in node.names:
                name = prefix + "." + item.name
                aliases[item.asname or item.name] = name
                names.extend((prefix, name))
        if any(forbidden(name) for name in names):
            findings.append((node.lineno, "HTTP adapter import in domain module"))

    for node in ast.walk(tree):
        if isinstance(node, ast.arg) and node.annotation is not None:
            if full_name(node.annotation).endswith(".HttpRequest"):
                request_names.add(node.arg)
        if isinstance(node, ast.Assign) and isinstance(node.value, ast.Name):
            if node.value.id in request_names:
                request_names.update(
                    target.id for target in node.targets if isinstance(target, ast.Name)
                )
        if isinstance(node, ast.arg) and node.arg in {"request", "http_request"}:
            findings.append((node.lineno, "HTTP request parameter in domain module"))
        if (
            isinstance(node, ast.Attribute)
            and node.attr in HTTP_ATTRIBUTES
            and full_name(node.value).split(".")[0] in request_names
        ):
            findings.append((node.lineno, "HTTP request attribute in domain module"))
        if isinstance(node, ast.Name) and full_name(node).endswith(".HttpRequest"):
            findings.append((node.lineno, "HttpRequest dependency in domain module"))
        if isinstance(node, ast.Call) and full_name(node.func) in {
            "__import__",
            "importlib.import_module",
        }:
            if node.args and isinstance(node.args[0], ast.Constant):
                name = node.args[0].value
                if isinstance(name, str):
                    if name.startswith("."):
                        name = module.rsplit(".", 1)[0] + name
                    if forbidden(name):
                        findings.append(
                            (node.lineno, "Dynamic HTTP adapter import in domain module")
                        )
    return sorted(set(findings))


def check_boundaries(backend_root):
    findings = []
    for app in ("access", "notifications", "maestras", "operations", "workloads"):
        for path in sorted((Path(backend_root) / app).rglob("*.py")):
            if "migrations" in path.parts:
                continue
            module = ".".join(path.relative_to(backend_root).with_suffix("").parts)
            source = path.read_text(encoding="utf-8")
            if protected_module(path) or (app == "notifications" and path.stem == "services"):
                for line, reason in [
                    *violations(source, module),
                    *cross_module_violations(source, module),
                ]:
                    findings.append(f"{path.relative_to(backend_root)}:{line}: {reason}")
    for finding in findings:
        print(finding, flush=True)
    if not findings:
        print(
            "Backend dependency boundaries: OK (session_services is the web exception)", flush=True
        )
    return not findings
