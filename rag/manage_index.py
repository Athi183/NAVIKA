"""List knowledge-base releases or safely roll back to a prior valid release."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

from index_manager import rollback_active_index


RAG_DIR = Path(__file__).resolve().parent
INDEX_ROOT = Path(os.environ.get("NAVIKA_INDEX_ROOT", RAG_DIR / "indexes")).expanduser().resolve()
ACTIVE_POINTER = Path(os.environ.get("NAVIKA_ACTIVE_INDEX_FILE", RAG_DIR / "active_index.json")).expanduser().resolve()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--list", action="store_true", help="List built index releases and the active one.")
    group.add_argument("--rollback", metavar="BUILD_ID", help="Activate an existing validated release.")
    args = parser.parse_args()

    if args.rollback:
        pointer = rollback_active_index(RAG_DIR, args.rollback, INDEX_ROOT, ACTIVE_POINTER)
        print(f"Active knowledge base is now {pointer['build_id']}.")
        return

    active_file = ACTIVE_POINTER
    active_id = json.loads(active_file.read_text(encoding="utf-8")).get("build_id") if active_file.is_file() else None
    if not INDEX_ROOT.is_dir():
        print("No versioned index releases found.")
        return
    for directory in sorted(INDEX_ROOT.iterdir(), reverse=True):
        manifest_path = directory / "manifest.json"
        if not directory.is_dir() or not manifest_path.is_file():
            continue
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        marker = " (active)" if manifest.get("build_id") == active_id else ""
        print(
            f"{manifest.get('build_id')}{marker}: "
            f"{manifest.get('document_count')} documents, {manifest.get('chunk_count')} chunks, "
            f"{manifest.get('built_at')}"
        )


if __name__ == "__main__":
    main()
