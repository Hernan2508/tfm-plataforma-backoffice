"""Review preserved110 source bytes; never execute a domain test or runtime action."""

import ast
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BASE = (
    ROOT.parent
    / ".local-runtime/host/tmp/quality-source-851aebbd32014d74948757ab9c76c754"
)
OLD = "8d34df7dbf3c6fab2d2b88bcb2045d6797120be97b55d82f7e2d29aaa5a9ff2f"
CONTRACT = "a71c3306ede32385a70bb2ab5dce219a046092f355d532daa1c85cc664c678e7"
CHANGED = {
    "backend/README.md",
    "backend/access/api.py",
    "backend/access/contracts.py",
    "backend/access/mail.py",
    "backend/access/mail_content.py",
    "backend/access/models.py",
    "backend/access/queries.py",
    "backend/access/templates/mail/account.html",
    "backend/access/templates/mail/account.txt",
    "backend/access/urls.py",
    "backend/config/settings.py",
    "backend/notifications/groups.py",
    "backend/notifications/models.py",
    "backend/notifications/outbox.py",
    "backend/notifications/preferences.py",
    "backend/notifications/queries.py",
    "backend/notifications/services.py",
    "backend/operations/health.py",
    "backend/pyproject.toml",
    "backend/tests/test_routes.py",
    "backend/tests/test_schema.py",
    "backend/tools/dependency_boundaries.py",
    "contracts/access.openapi.json",
}
# Explicit bridges affected by119, covered by actual current PG flow/races/mail/
# activation and migration evidence. This review does not certify new SSE behavior.
BRIDGES = {
    "backend/access/contracts.py": {"validate_input"},
    "backend/access/mail.py": {
        "deliver",
        "finish",
        "claim_delivery",
        "finish_claim",
        "process_mail_once",
    },
    "backend/access/mail_content.py": {"render_message"},
    "backend/access/queries.py": {"access_retention_counts"},
    "backend/notifications/models.py": {"Notification", "NotificationOutbox"},
    "backend/notifications/outbox.py": {"bind_event", "distribute_claim"},
    "backend/notifications/queries.py": {"visible_for_actor"},
    "backend/operations/health.py": {"operational_snapshot"},
    "backend/tests/test_routes.py": None,
    "backend/tests/test_schema.py": None,
    "backend/tools/dependency_boundaries.py": None,
}


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def definitions(path):
    tree = ast.parse(path.read_text(encoding="utf-8-sig"))
    return {
        node.name: ast.dump(node, include_attributes=False)
        for node in tree.body
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))
    }


manifest = json.loads((BASE / "source-manifest.json").read_text(encoding="utf-8-sig"))
files = manifest["files"]
assert manifest["source"]["sha256"] == OLD
assert len(files) == 243
assert (
    hashlib.sha256(
        "\n".join(f["path"] + ":" + f["sha256"] for f in files).encode()
    ).hexdigest()
    == OLD
)
unchanged, changed, ast_changes = [], [], {}
for item in files:
    name = item["path"]
    before, after = BASE / name, ROOT / name
    assert before.is_file() and after.is_file(), name
    assert sha(before) == item["sha256"], name
    current = sha(after)
    if current == item["sha256"]:
        unchanged.append(item)
        continue
    assert name in CHANGED, name
    changed.append({"path": name, "before": item["sha256"], "after": current})
    if name.endswith(".py"):
        old, new = definitions(before), definitions(after)
        altered = {key for key in old if key not in new or old[key] != new[key]}
        allowed = BRIDGES.get(name, set())
        assert allowed is None or altered <= allowed, (name, altered)
        ast_changes[name] = sorted(altered)
assert {item["path"] for item in changed} == CHANGED
# Entire domain implementations and legacy domain test files remain byte-identical.
domain = [
    item
    for item in unchanged
    if item["path"].startswith(("backend/maestras/", "backend/operations/"))
    or item["path"]
    in {
        "backend/tests/test_increment_api.py",
        "backend/tests/test_internal_increment.py",
        "backend/tests/test_operations.py",
        "backend/tests/test_master_files.py",
        "backend/tests/test_mail_routing.py",
    }
]
assert domain and all(
    name in {item["path"] for item in unchanged}
    for name in (
        "backend/tests/test_increment_api.py",
        "backend/tests/test_internal_increment.py",
        "backend/tests/test_operations.py",
        "backend/tests/test_master_files.py",
        "backend/tests/test_mail_routing.py",
    )
)
baseline = json.loads((BASE / "contracts/access.openapi.json").read_bytes())
assert sha(BASE / "contracts/access.openapi.json") == CONTRACT
current = json.loads((ROOT / "contracts/access.openapi.json").read_bytes())
assert all(current["paths"][key] == value for key, value in baseline["paths"].items())
print(
    json.dumps(
        {
            "kind": "legacy-component-byte-and-definition-review-not-new-tests",
            "historical_backend_sha256": OLD,
            "historical_contract_sha256": CONTRACT,
            "baseline_manifest_sha256": sha(BASE / "source-manifest.json"),
            "unchanged": unchanged,
            "changed_bridges_requiring_current_pg": changed,
            "changed_legacy_definitions": ast_changes,
            "unchanged_domain_components": domain,
            "legacy110_paths_identical": True,
            "new_tests_executed": False,
            "SSE_promotion_certified": False,
        }
    )
)
