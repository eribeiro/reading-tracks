"""Shared JSON and naming helpers for ReadingTracks maintenance scripts."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

# Curated relation types for data/relations.json. Edges without one are plain
# "read_before" ordering hints. Keep SCHEMA.md's table in sync.
RELATION_TYPES = ("builds_on", "simplifies", "supersedes", "refines", "contradicts")
RELATION_NOTE_MAX = 120


def slugify(value: str, fallback: str = "item") -> str:
    """Return a lowercase, hyphenated identifier."""
    value = value.casefold().replace("&", " and ")
    value = re.sub(r"[^a-z0-9]+", "-", value).strip("-")
    return value or fallback


def unique_slug(preferred: str, used: set[str]) -> str:
    """Return an unused slug and add a numeric suffix when necessary."""
    candidate = preferred
    suffix = 2
    while candidate in used:
        candidate = f"{preferred}-{suffix}"
        suffix += 1
    return candidate


def load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        loaded = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise ValueError(f"Invalid JSON in {path}: {exc}") from exc
    return default if loaded is None else loaded


def render_json(value: Any) -> str:
    """The canonical on-disk format for catalog files: 2-space indent, UTF-8
    characters unescaped, key order preserved, trailing newline."""
    return json.dumps(value, ensure_ascii=False, indent=2) + "\n"


def dump_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(render_json(value), encoding="utf-8")

