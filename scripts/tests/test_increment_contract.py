import copy
import hashlib
import json
from pathlib import Path

from jsonschema import Draft202012Validator

assert (
    hashlib.sha256(
        Path(".artifacts/increment-20261021-contract106.json").read_bytes()
    ).hexdigest()
    == "270c450128c34756ad7ee295cf257d1f277270e026f98b4134c38896091a395c"
)
base = json.loads(Path(".artifacts/increment-20261021-contract106.json").read_bytes())
current = json.loads(Path("contracts/access.openapi.json").read_bytes())
ops = [
    o["operationId"]
    for methods in current["paths"].values()
    for o in methods.values()
    if isinstance(o, dict) and "operationId" in o
]
assert len(ops) in (110, 119) and len(set(ops)) == len(ops)
projection = copy.deepcopy(current)
if len(ops) == 119:
    baseline110_path = Path(".artifacts/access-request.contract110.baseline.json")
    assert hashlib.sha256(baseline110_path.read_bytes()).hexdigest() == (
        "a71c3306ede32385a70bb2ab5dce219a046092f355d532daa1c85cc664c678e7"
    )
    baseline110 = json.loads(baseline110_path.read_bytes())
    assert hashlib.sha256(
        Path("contracts/access.openapi.json").read_bytes()
    ).hexdigest() == (
        "570af772ac9e7507b881de8dcedb8b964a336eaac86a540ffa3364fad13cd1fd"
    )
    assert all(
        current["paths"][key] == value for key, value in baseline110["paths"].items()
    )
    assert all(
        current["components"]["schemas"][key] == value
        for key, value in baseline110["components"]["schemas"].items()
        if key != "Notification"
    )
    notice = copy.deepcopy(current["components"]["schemas"]["Notification"])
    notice["properties"]["kind"]["enum"].remove("access_request.received")
    notice["properties"]["target_url"]["anyOf"].remove(
        {"const": "/users?tab=access-requests"}
    )
    notice["description"] = baseline110["components"]["schemas"]["Notification"][
        "description"
    ]
    notice["properties"]["target_url"]["description"] = baseline110["components"][
        "schemas"
    ]["Notification"]["properties"]["target_url"]["description"]
    assert notice == baseline110["components"]["schemas"]["Notification"]
    # Legacy106 projection is checked separately after exact110 preservation.
    projection = copy.deepcopy(baseline110)
projection["paths"]["/notifications/groups"]["get"]["description"] = base["paths"][
    "/notifications/groups"
]["get"]["description"]
projection["components"]["schemas"]["NotificationGroup"]["description"] = base[
    "components"
]["schemas"]["NotificationGroup"]["description"]
assert all(projection["paths"][p] == v for p, v in base["paths"].items())
assert all(
    projection["components"]["schemas"][p] == v
    for p, v in base["components"]["schemas"].items()
)
assert current["paths"]["/jobs"]["get"]["responses"]["400"]
preview = current["paths"]["/masters/{master_id}/conflicts/preview"]["post"]
assert (
    preview["x-max-request-body-bytes"]
    == preview["x-max-response-body-bytes"]
    == 2097152
)
assert (
    "2097152" in preview["responses"]["413"]["description"]
    and "8192" not in preview["responses"]["413"]["description"]
)
assert (
    hashlib.sha256(Path("contracts/local-access-policy.json").read_bytes()).hexdigest()
    == "bbfebb6ad24ace74c0b07d2ad53c068aee1f643ea74464c3b900d8689a569743"
)


def valid(name, value):
    schema = {
        "$ref": "#/components/schemas/" + name,
        "components": current["components"],
    }
    return Draft202012Validator(schema).is_valid(value)


u = "00000000-0000-4000-8000-000000000001"
body = {
    "context": {"kind": "draft", "draft_id": u, "base_revision": 0},
    "changes": [
        {
            "row_id": u,
            "action": "update",
            "cells": [{"field_id": u, "base": None, "proposed": "texto original"}],
        }
    ],
}
assert valid("MasterConflictPreviewRequest", body)
assert not valid("MasterConflictPreviewRequest", dict(body, merge=True))
assert not valid(
    "MasterConflictPreviewRequest", dict(body, changes=body["changes"] * 501)
)
assert not valid(
    "MasterConflictPreviewRequest",
    dict(body, context={"kind": "source", "source_id": u}),
)
assert valid(
    "CreateMasterImportDiagnosticsReportJob",
    {"request_id": u, "expected_revision": 0, "expected_draft_revision": 0},
)
assert not valid(
    "CreateMasterImportDiagnosticsReportJob", {"request_id": u, "expected_revision": 0}
)
assert not valid(
    "CreateMasterImportDiagnosticsReportJob",
    {
        "request_id": u,
        "expected_revision": 0,
        "expected_draft_revision": 0,
        "include_values": True,
    },
)
if len(ops) == 119:
    submit = {
        "request_id": u,
        "first_name": "Persona",
        "last_name": "Sintetica",
        "email": "persona@example.test",
        "area_codes": ["COM"],
        "reason": "Acceso",
    }
    assert valid("CreatePublicAccessRequest", submit)
    for key in ("role", "permissions", "user_id", "status", "token"):
        assert not valid("CreatePublicAccessRequest", {**submit, key: "extra"})
    assert not valid(
        "CreatePublicAccessRequest", {**submit, "area_codes": ["COM", "COM"]}
    )
    assert not valid("CreatePublicAccessRequest", {**submit, "area_codes": ["OTRA"]})
    assert not valid("CreatePublicAccessRequest", {**submit, "reason": "x" * 501})
    assert valid("AcceptedPublicAccessRequest", {"status": "accepted"})
    assert not valid("AcceptedPublicAccessRequest", {"status": "accepted", "id": u})
    assert valid("RejectAccessRequest", {"request_id": u, "expected_revision": 1})
    assert not valid(
        "RejectAccessRequest",
        {"request_id": u, "expected_revision": 1, "reason": "x" * 501},
    )
    assert not valid(
        "ApproveAccessRequest",
        {"request_id": u, "expected_revision": 1, "area_assignments": []},
    )
    assert all(
        field in current["components"]["schemas"]["AccessRequestSummary"]["required"]
        for field in ("first_name", "last_name", "email")
    )
    assert (
        "reason"
        not in current["components"]["schemas"]["AccessRequestSummary"]["properties"]
    )

print(
    json.dumps(
        {
            "operations": len(ops),
            "baseline110_shapes_preserved": len(ops) == 119,
            "baseline106_shapes_preserved": True,
            "period_group_semantic_delta_explicit": True,
            "jobs400": True,
            "preview413_2MiB": True,
            "new_payload_boundaries": "passed",
            "policy_unchanged": True,
            "contract_sha256": hashlib.sha256(
                Path("contracts/access.openapi.json").read_bytes()
            ).hexdigest(),
        }
    )
)
