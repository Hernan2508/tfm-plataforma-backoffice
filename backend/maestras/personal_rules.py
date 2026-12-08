"""Non-blocking repetition observations for daily Personal replicas."""

from collections import defaultdict

from .personal_schema import is_period


def repetition_key(code, fields, values):
    from .validation import fingerprint

    selected = [f for f in fields if not f["retired"]]
    if code == "duplicate_dni":
        selected = [f for f in selected if f["source_name"] == "DNI"]
        value = values.get(selected[0]["id"]) if selected else None
        return fingerprint([value]) if isinstance(value, str) and value.strip() else None
    return fingerprint([values.get(f["id"]) for f in selected])


def diagnose_personal(fields, rows, *, period=None, extra=()):
    from .validation import diagnostic

    rows = list(rows)
    diagnostics = list(extra)
    memberships = {row_id: [] for row_id, _ in rows}
    for code in ("duplicate_dni", "duplicate_row"):
        groups = defaultdict(list)
        selected = [
            f["id"]
            for f in fields
            if not f["retired"] and (code == "duplicate_row" or f["source_name"] == "DNI")
        ]
        for row_id, values in rows:
            key = repetition_key(code, fields, values)
            if key is not None:
                groups[key].append(row_id)
        for ids in groups.values():
            if len(ids) < 2:
                continue
            diagnostics.append(diagnostic(code, "warning", ids, selected, count=len(ids) - 1))
            for row_id in ids:
                memberships[row_id].append(diagnostic(code, "warning", [row_id], selected))
    if period is not None:
        field = next(f for f in fields if is_period(f))
        wrong = [
            row_id for row_id, values in rows if values.get(field["id"]) != period.replace("-", "")
        ]
        if wrong:
            diagnostics.append(diagnostic("period_mismatch", "error", wrong, [field["id"]]))
            for row_id in wrong:
                memberships[row_id].append(
                    diagnostic("period_mismatch", "error", [row_id], [field["id"]])
                )
    errors = sum(d["count"] for d in diagnostics if d["severity"] == "error")
    warnings = sum(d["count"] for d in diagnostics if d["severity"] == "warning")
    return (
        {
            "row_count": len(rows),
            "error_count": errors,
            "warning_count": warnings,
            "is_valid": errors == 0,
        },
        diagnostics,
        memberships,
    )
