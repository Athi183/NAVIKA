import hashlib
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from build_place_index import build_place_index
from index_manager import ingestion_lock, resolve_active_index, rollback_active_index
from knowledge_registry import attach_chunk_ids, commit_registry, merge_documents_preserving_missing, prepare_documents
from source_monitor import check_source


class KnowledgeManagementTests(unittest.TestCase):
    def test_place_catalog_source_includes_all_ramanujan_floors(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "places.sqlite"
            count = build_place_index(output)
            with sqlite3.connect(output) as connection:
                floors = {row[0] for row in connection.execute(
                    "SELECT DISTINCT floor_key FROM places WHERE building='Ramanujan Block'"
                )}
        self.assertGreater(count, 0)
        self.assertEqual(floors, {f"R{floor}" for floor in range(7)})

    def test_registry_assigns_versions_and_persists_chunk_provenance(self):
        with tempfile.TemporaryDirectory() as directory:
            registry = Path(directory) / "registry.sqlite"
            doc = SimpleNamespace(page_content="Room 101", metadata={"source": "https://example.edu/rooms", "title": "Rooms", "content_type": "html"})
            prepared, records = prepare_documents([doc, doc], registry, "2026-12-13T00:00:00+00:00")
            self.assertEqual(len(prepared), 1)
            self.assertEqual(records[0]["document_version"], 1)
            chunks = [SimpleNamespace(page_content="Room 101", metadata=dict(prepared[0].metadata))]
            chunk_rows = attach_chunk_ids(chunks, "2026-12-13T00:00:00+00:00")
            commit_registry(registry, records, chunk_rows)

            changed = SimpleNamespace(page_content="Room 101 and Room 102", metadata={"source": "https://example.edu/rooms", "title": "Rooms", "content_type": "html"})
            _, changed_records = prepare_documents([changed], registry, "2026-12-14T00:00:00+00:00")
            self.assertEqual(changed_records[0]["document_version"], 2)
            self.assertEqual(changed_records[0]["document_id"], records[0]["document_id"])

    def test_versioned_corpus_preserves_document_versions_in_a_fresh_ci_registry(self):
        with tempfile.TemporaryDirectory() as directory:
            metadata = {
                "source": "https://example.edu/rooms",
                "title": "Rooms",
                "content_type": "html",
            }
            original = SimpleNamespace(page_content="Room 101", metadata=metadata)
            prepared, records = prepare_documents([original], Path(directory) / "first.sqlite", "2026-12-13T00:00:00+00:00")
            previous_metadata = dict(prepared[0].metadata)
            changed = SimpleNamespace(page_content="Room 101 and Room 102", metadata=previous_metadata)
            _, refreshed = prepare_documents([changed], Path(directory) / "fresh-ci.sqlite", "2026-12-14T00:00:00+00:00")
        self.assertEqual(refreshed[0]["document_id"], records[0]["document_id"])
        self.assertEqual(refreshed[0]["document_version"], 2)

    def test_missing_sources_are_preserved_unless_confirmed_removed(self):
        old = SimpleNamespace(page_content="old facts", metadata={"source": "https://example.edu/old", "title": "Old", "content_type": "html"})
        fresh = SimpleNamespace(page_content="new facts", metadata={"source": "https://example.edu/new", "title": "New", "content_type": "html"})
        merged, preserved = merge_documents_preserving_missing([old], [fresh])
        self.assertEqual(len(merged), 2)
        self.assertEqual(preserved, 1)
        merged, preserved = merge_documents_preserving_missing([old], [fresh], {"https://example.edu/old"})
        self.assertEqual(len(merged), 1)
        self.assertEqual(preserved, 0)

    @patch("source_monitor.requests.head")
    def test_source_monitor_distinguishes_unchanged_from_confirmed_deletion(self, head):
        head.return_value.status_code = 304
        head.return_value.headers = {}
        result = check_source("https://example.edu/", etag='"v1"')
        self.assertEqual(result["status"], "unchanged")
        self.assertEqual(head.call_args.kwargs["headers"]["If-None-Match"], '"v1"')

        head.return_value.status_code = 410
        result = check_source("https://example.edu/")
        self.assertEqual(result["status"], "confirmed_deleted")

        head.return_value.status_code = 404
        result = check_source("https://example.edu/")
        self.assertEqual(result["status"], "inconclusive")

    def test_active_release_integrity_and_rollback(self):
        with tempfile.TemporaryDirectory() as directory:
            rag_dir = Path(directory) / "rag"
            release = rag_dir / "indexes" / "release-1"
            release.mkdir(parents=True)
            file_info = {}
            for name, content in (("index.faiss", b"faiss"), ("index.pkl", b"pickle")):
                path = release / name
                path.write_bytes(content)
                file_info[name] = {"sha256": hashlib.sha256(content).hexdigest(), "bytes": len(content)}
            manifest = {"schema_version": 1, "build_id": "release-1", "files": file_info, "embedding_model": "test"}
            (release / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            (rag_dir / "active_index.json").write_text(json.dumps({
                "schema_version": 1,
                "build_id": "release-1",
                "relative_path": "indexes/release-1",
            }), encoding="utf-8")

            path, loaded_manifest = resolve_active_index(rag_dir)
            self.assertEqual(path, release.resolve())
            self.assertEqual(loaded_manifest["build_id"], "release-1")
            self.assertEqual(rollback_active_index(rag_dir, "release-1")["build_id"], "release-1")

            (release / "index.faiss").write_bytes(b"corrupt")
            with self.assertRaisesRegex(ValueError, "integrity"):
                resolve_active_index(rag_dir)

    def test_ingestion_lock_rejects_overlapping_builds(self):
        with tempfile.TemporaryDirectory() as directory:
            with ingestion_lock(Path(directory)):
                with self.assertRaisesRegex(RuntimeError, "already running"):
                    with ingestion_lock(Path(directory)):
                        pass


if __name__ == "__main__":
    unittest.main()
