"""Deterministic many-to-one classification, without multiplying PSI records."""

import hashlib
import re
import unicodedata
from collections import defaultdict

from access.errors import AccessError

CATEGORIES = ("com", "non_com", "unmatched", "ambiguous")


def canonical(value):
    return unicodedata.normalize("NFC", value or "").strip()


def counts():
    return dict.fromkeys(CATEGORIES, 0)


def column(headers, label):
    normalized = [canonical(header).casefold() for header in headers]
    if normalized.count(label.casefold()) != 1:
        raise AccessError("conflict", 409, f"La fuente debe contener la columna {label}.")
    return normalized.index(label.casefold())


def back_lookup(headers, rows):
    key_index = column(headers, "Back_Office_BA")
    owner_index = column(headers, "Gestiona_Com_BA_Final")
    mapping = defaultdict(set)
    for row in rows:
        key = canonical(row[key_index])
        if key:
            mapping[key].add(canonical(row[owner_index]) == "COM")
    return mapping


def classify(headers, rows, lookup):
    index = column(headers, "Quiebre")
    total, received = counts(), counts()
    groups = {}
    for row in rows:
        key = canonical(row["values"][index])
        match = lookup.get(key, set())
        category = (
            "unmatched"
            if not match
            else "ambiguous"
            if len(match) > 1
            else "com"
            if True in match
            else "non_com"
        )
        total[category] += 1
        if row["category"] == "recepcionados":
            received[category] += 1
            if category == "com":
                identifier = hashlib.sha256(key.encode("utf-8")).hexdigest()
                group = groups.setdefault(
                    identifier, {"id": identifier, "name": key, "positions": []}
                )
                group["positions"].append(row["position"])
    if len(groups) > 1000:
        raise AccessError(
            "conflict", 409, "La carga supera 1.000 backs. Divide el archivo antes de generar."
        )
    return total, received, sorted(groups.values(), key=lambda group: group["name"])


def group_filename(group, day):
    stem = (
        re.sub(
            r"[^A-Za-z0-9_-]+",
            "-",
            unicodedata.normalize("NFKD", group["name"]).encode("ascii", "ignore").decode(),
        ).strip("-")[:60]
        or "back"
    )
    return f"Cargas_{day}_{stem}_{group['id'][:12]}.csv"
