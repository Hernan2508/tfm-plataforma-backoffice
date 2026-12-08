"""Backend quality entrypoint; caller supplies environment and test services."""

import argparse
import re
import subprocess
import sys
from pathlib import Path

from dependency_boundaries import check_boundaries


def check_source_encoding(backend_root):
    """Catch broken UTF-8 and known mojibake sequences without echoing file content."""
    suspicious = re.compile(r"\u00c3[\u0080-\u00bf]|\u00c2[\u0080-\u00bf]|\ufffd")
    extensions = {".py", ".md", ".toml", ".ps1", ".in", ".lock"}
    for path in sorted(backend_root.rglob("*")):
        if not path.is_file() or any(
            part in {".venv", "__pycache__", ".ruff_cache"} for part in path.parts
        ):
            continue
        if path.suffix not in extensions and path.name != "Dockerfile":
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeError:
            print(f"Invalid UTF-8: {path.relative_to(backend_root)}", flush=True)
            return False
        for line_number, line in enumerate(text.splitlines(), start=1):
            if suspicious.search(line):
                print(
                    f"Possible mojibake: {path.relative_to(backend_root)}:{line_number}", flush=True
                )
                return False
    print("Backend source encoding: UTF-8 OK", flush=True)
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tests", action="store_true", help="Run the complete backend test suite")
    options = parser.parse_args()
    backend_root = Path(__file__).resolve().parents[1]
    if not check_source_encoding(backend_root) or not check_boundaries(backend_root):
        return 1
    commands = [
        ["-m", "ruff", "check", ".", "--config", "pyproject.toml"],
        ["-m", "ruff", "format", "--check", ".", "--config", "pyproject.toml"],
        ["manage.py", "check"],
        ["manage.py", "makemigrations", "--check", "--dry-run"],
        [
            "manage.py",
            "test",
            *(["tests"] if options.tests else ["tests.test_routes", "tests.test_boundaries"]),
            "--noinput",
        ],
    ]
    for arguments in commands:
        print("Backend quality: " + " ".join(arguments), flush=True)
        result = subprocess.run([sys.executable, *arguments], cwd=backend_root, check=False)
        if result.returncode != 0:
            return result.returncode
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
