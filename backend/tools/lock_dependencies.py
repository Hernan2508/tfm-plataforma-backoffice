"""Lock installed resolved runtime closure using PyPI release SHA256 metadata.

Run after installing requirements.in in a fresh venv. Docker installs the lock
with --require-hashes; wheel downloads are not needed merely to obtain hashes.
"""

import argparse
import importlib.metadata
import json
from pathlib import Path
from urllib.request import urlopen

from packaging.requirements import Requirement
from packaging.utils import canonicalize_name

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description="Lock installed dependency closure with PyPI hashes")
parser.add_argument("--input", default="requirements.in")
parser.add_argument("--output", default="requirements.lock")
args = parser.parse_args()
pending = [
    Requirement(line)
    for line in (root / args.input).read_text().splitlines()
    if line and not line.startswith("#")
]
seen = {}
while pending:
    requirement = pending.pop()
    name = canonicalize_name(requirement.name)
    if name in seen:
        continue
    dist = importlib.metadata.distribution(name)
    seen[name] = dist.version
    for text in dist.requires or []:
        dep = Requirement(text)
        extras = requirement.extras or {""}
        if not dep.marker or any(dep.marker.evaluate({"extra": extra}) for extra in extras):
            pending.append(dep)
lines = [
    f"# Dependency closure resolved from {args.input}; PyPI release SHA256 hashes.",
    f"# Regenerate: python tools/lock_dependencies.py --input {args.input} --output {args.output}",
]
for name, version in sorted(seen.items()):
    with urlopen(f"https://pypi.org/pypi/{name}/{version}/json", timeout=60) as response:
        metadata = json.load(response)
    hashes = sorted({file["digests"]["sha256"] for file in metadata["urls"]})
    if not hashes:
        raise RuntimeError("Missing release hashes: " + name)
    lines.append(f"{name}=={version} \\")
    lines.extend(
        "    --hash=sha256:" + digest + (" \\" if index < len(hashes) - 1 else "")
        for index, digest in enumerate(hashes)
    )
(root / args.output).write_text("\n".join(lines) + "\n", encoding="utf-8")
print(f"Locked {len(seen)} packages with release hashes.")
