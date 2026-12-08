"""Exact affected-record counts from complete rows, with bounded presentation examples."""

SUMMARY_KEY = "_observation_summary"
WHITESPACE_KEY = "_key_whitespace"


def validation_counts(summary):
    """Keep the established validation wire separate from stored presentation metadata."""
    return {key: summary[key] for key in ("row_count", "error_count", "warning_count", "is_valid")}


def present_observation_summary(summary):
    observations = summary.get(SUMMARY_KEY)
    if observations is None:
        return None
    information = summary.get(WHITESPACE_KEY)
    return {**observations, **({"key_whitespace": information} if information else {})}


def summarize_observations(fields, rows):
    from .personal_rules import repetition_key
    from .quality_rules import is_matriz_unica

    names = {field["id"]: field["source_name"] for field in fields}
    key_fields = (
        [field for field in fields if field["is_key"] and not field["retired"]]
        if is_matriz_unica(fields)
        else []
    )
    whitespace_rows, whitespace_numbers, whitespace_fields = set(), set(), set()
    whitespace_cells = 0
    groups = {}
    for row in rows:
        padded = [
            field
            for field in key_fields
            if isinstance(value := row.values.get(field["id"]), str)
            and value.strip()
            and value != value.strip()
        ]
        if padded:
            whitespace_rows.add(row.row_id)
            whitespace_numbers.add(row.source_row)
            whitespace_fields.update(field["source_name"] for field in padded)
            whitespace_cells += len(padded)
        for issue in row.diagnostics:
            key = (issue["severity"], issue["code"])
            group = groups.setdefault(
                key,
                {"rows": set(), "keys": set(), "numbers": set(), "fields": set(), "occurrences": 0},
            )
            group["rows"].add(row.row_id)
            group["numbers"].add(row.source_row)
            group["fields"].update(names[field] for field in issue["field_ids"])
            group["occurrences"] += issue["count"]
            if issue["code"] == "duplicate_key":
                group["keys"].add(row.key_hash)
            elif issue["code"] in ("duplicate_dni", "duplicate_row"):
                group["keys"].add(repetition_key(issue["code"], fields, row.values))
    records = {"error": set(), "warning": set()}
    types = {"error": 0, "warning": 0}
    result = []
    for (severity, code), group in sorted(groups.items()):
        records[severity].update(group["rows"])
        types[severity] += 1
        count = len(group["rows"])
        result.append(
            {
                "code": code,
                "severity": severity,
                "record_count": count,
                "occurrence_count": count - len(group["keys"])
                if code in ("duplicate_key", "duplicate_dni", "duplicate_row")
                else group["occurrences"],
                "row_numbers": sorted(group["numbers"])[:10],
                "fields": sorted(group["fields"])[:10],
            }
        )
    summary = {
        "groups": result,
        "error_type_count": types["error"],
        "warning_type_count": types["warning"],
        "error_record_count": len(records["error"]),
        "warning_record_count": len(records["warning"]),
        "affected_record_count": len(records["error"] | records["warning"]),
    }
    if whitespace_rows:
        summary["key_whitespace"] = {
            "record_count": len(whitespace_rows),
            "cell_count": whitespace_cells,
            "row_numbers": sorted(whitespace_numbers)[:10],
            "fields": sorted(whitespace_fields)[:10],
        }
    return summary
