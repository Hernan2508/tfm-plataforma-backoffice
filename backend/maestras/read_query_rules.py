"""Bounded exact selection descriptors shared by PostgreSQL and original-file reads."""

import hashlib
import json
import re
from functools import cmp_to_key

from access.errors import AccessError

from .row_filters import column_filters
from .validation import active_fields

KEY = re.compile(r"[0-9a-f]{64}\Z")


def selector_prefix(master_id, field_id):
    return f"tfm-filter-v2|{master_id}|{field_id}|"


def value_key(master_id, field_id, value):
    tagged = "null" if value is None else "text|" + value
    return hashlib.sha256(
        (selector_prefix(master_id, field_id) + tagged).encode("utf-8")
    ).hexdigest()


def text(value, *, maximum=150):
    if not isinstance(value, str) or len(value) > maximum or "\x00" in value:
        raise AccessError("validation_error")
    try:
        value.encode("utf-8")
    except UnicodeError:
        raise AccessError("validation_error") from None
    return value


def integer(value, minimum, maximum=None):
    if type(value) is not int or value < minimum or (maximum is not None and value > maximum):
        raise AccessError("validation_error")
    return value


def keys(value):
    if not isinstance(value, list) or any(
        not isinstance(key, str) or not KEY.fullmatch(key) for key in value
    ):
        raise AccessError("validation_error")
    if len(value) != len(set(value)):
        raise AccessError("validation_error")
    return value


def parse_query(data, fields, kind, *, facets=False):
    if not isinstance(data, dict):
        raise AccessError("validation_error")
    allowed = {"expected_revision", "q", "column_filters", "column_filters_v2"}
    allowed |= (
        {"field_id", "value_search", "direction", "nulls", "cursor"}
        if facets
        else {"page", "page_size", "sort"}
    )
    if kind == "import":
        allowed.add("issue")
    if kind in {"version", "source"}:
        allowed.discard("expected_revision")
    if set(data) - allowed:
        raise AccessError("validation_error")
    if kind in {"draft", "import"}:
        integer(data.get("expected_revision"), 0)
    fields_ids = {field["id"] for field in active_fields(fields)}
    legacy = data.get("column_filters", {})
    if not isinstance(legacy, dict):
        raise AccessError("validation_error")
    legacy = column_filters(json.dumps(legacy, ensure_ascii=False), fields)
    v2 = data.get("column_filters_v2", {"version": 2, "columns": {}})
    if (
        not isinstance(v2, dict)
        or set(v2) != {"version", "columns"}
        or type(v2["version"]) is not int
        or v2["version"] != 2
    ):
        raise AccessError("validation_error")
    columns = v2["columns"]
    if (
        not isinstance(columns, dict)
        or set(columns) - fields_ids
        or set(columns) & set(data.get("column_filters", {}))
    ):
        raise AccessError("validation_error")
    if len(set(columns) | set(data.get("column_filters", {}))) > 20:
        raise AccessError("validation_error")
    key_count = 0
    for rule in columns.values():
        if not isinstance(rule, dict):
            raise AccessError("validation_error")
        mode = rule.get("mode")
        if not isinstance(mode, str):
            raise AccessError("validation_error")
        shape = {
            "values": {"mode", "keys"},
            "all": {"mode", "exclude_keys"},
            "search": {"mode", "search", "include_keys", "exclude_keys"},
        }.get(mode)
        if shape is None or set(rule) != shape:
            raise AccessError("validation_error")
        for name in ("keys", "include_keys", "exclude_keys"):
            if name in rule:
                key_count += len(keys(rule[name]))
        if mode == "search":
            text(rule["search"])
            if set(rule["include_keys"]) & set(rule["exclude_keys"]):
                raise AccessError("validation_error")
    if key_count > 200:
        raise AccessError("validation_error")
    normalized = {"q": text(data.get("q", "")).strip(), "legacy": legacy, "columns": columns}
    if kind == "import":
        issue = data.get("issue", "all")
        if issue not in {"all", "error", "warning"}:
            raise AccessError("validation_error")
        normalized["issue"] = issue
    if facets:
        field = data.get("field_id")
        if field not in fields_ids:
            raise AccessError("validation_error")
        normalized.update(
            field_id=field,
            value_search=text(data.get("value_search", "")),
            direction=data.get("direction", "asc"),
            nulls=data.get("nulls", "first"),
        )
        if "cursor" in data:
            text(data["cursor"], maximum=2048)
    else:
        normalized.update(
            page=integer(data.get("page", 1), 1),
            page_size=integer(data.get("page_size", 50), 1, 100),
        )
        if "sort" in data:
            sort = data["sort"]
            if (
                not isinstance(sort, dict)
                or set(sort) != {"field_id", "direction", "nulls"}
                or sort["field_id"] not in fields_ids
            ):
                raise AccessError("validation_error")
            normalized["sort"] = sort
    order = normalized if facets else normalized.get("sort")
    if order and (
        order["direction"] not in {"asc", "desc"} or order["nulls"] not in {"first", "last"}
    ):
        raise AccessError("validation_error")
    return normalized


def selected(value, rule, master_id, field_id):
    key = value_key(master_id, field_id, value)
    if rule["mode"] == "values":
        return key in rule["keys"]
    if rule["mode"] == "all":
        return key not in rule["exclude_keys"]
    return (
        (value is not None and rule["search"] in value) or key in rule["include_keys"]
    ) and key not in rule["exclude_keys"]


def compare_values(left, right, direction, nulls):
    if left is None or right is None:
        if left is right:
            return 0
        return (-1 if nulls == "first" else 1) if left is None else (1 if nulls == "first" else -1)
    comparison = (left > right) - (left < right)
    return -comparison if direction == "desc" else comparison


def sort_source(records, field, direction, nulls):
    return sorted(
        records,
        key=cmp_to_key(
            lambda a, b: compare_values(a[1].get(field), b[1].get(field), direction, nulls)
        ),
    )
