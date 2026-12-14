"""SQLite registry for stable source-document and indexed-chunk identity."""
from __future__ import annotations

import hashlib
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def sha256_text(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def document_identity(document) -> tuple[str, str, str, str]:
    metadata = dict(document.metadata or {})
    source = str(metadata.get("source") or "local://unknown")
    title = str(metadata.get("title") or source)
    source_type = str(metadata.get("content_type") or metadata.get("category") or "text")
    identity = "\0".join((source, title, source_type, str(metadata.get("table_number", ""))))
    return sha256_text(identity), source, title, source_type


def merge_documents_preserving_missing(previous_documents, fetched_documents, confirmed_deleted_sources=()):
    """Replace observed documents while retaining sources not confirmed removed."""
    deleted = set(confirmed_deleted_sources)
    merged = {
        document_identity(document)[0]: document
        for document in previous_documents
        if document_identity(document)[1] not in deleted
    }
    observed = set()
    for document in fetched_documents:
        document_id, _, _, _ = document_identity(document)
        observed.add(document_id)
        merged[document_id] = document
    preserved_count = sum(1 for document_id in merged if document_id not in observed)
    return list(merged.values()), preserved_count


def initialize_registry(database_path: Path) -> None:
    database_path = Path(database_path)
    database_path.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(database_path) as connection:
        connection.executescript("""
            CREATE TABLE IF NOT EXISTS documents (
                document_id TEXT PRIMARY KEY,
                source TEXT NOT NULL,
                title TEXT NOT NULL,
                source_type TEXT NOT NULL,
                content_hash TEXT NOT NULL,
                document_version INTEGER NOT NULL,
                last_checked TEXT NOT NULL,
                last_successful_fetch TEXT,
                last_changed TEXT NOT NULL,
                etag TEXT,
                last_modified TEXT,
                active INTEGER NOT NULL DEFAULT 1,
                last_ingestion_status TEXT NOT NULL,
                metadata_json TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS chunks (
                chunk_id TEXT PRIMARY KEY,
                document_id TEXT NOT NULL REFERENCES documents(document_id),
                document_version INTEGER NOT NULL,
                content_hash TEXT NOT NULL,
                active INTEGER NOT NULL DEFAULT 1,
                indexed_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_chunks_document ON chunks(document_id, active);
        """)
        document_columns = {row[1] for row in connection.execute("PRAGMA table_info(documents)")}
        if "etag" not in document_columns:
            connection.execute("ALTER TABLE documents ADD COLUMN etag TEXT")
        if "last_modified" not in document_columns:
            connection.execute("ALTER TABLE documents ADD COLUMN last_modified TEXT")


def prepare_documents(documents, database_path: Path, checked_at: str | None = None):
    """Attach stable provenance/version metadata and deduplicate source records.

    Returns (documents, registry_records). Existing registry content is read
    only here; callers persist records only after a new FAISS index is active.
    """
    initialize_registry(database_path)
    checked_at = checked_at or utc_now()
    with sqlite3.connect(database_path) as connection:
        connection.row_factory = sqlite3.Row
        previous = {row["document_id"]: dict(row) for row in connection.execute("SELECT * FROM documents")}

    prepared = []
    records = []
    seen = set()
    for document in documents:
        metadata = dict(document.metadata or {})
        document_id, source, title, source_type = document_identity(document)
        body = str(document.page_content)
        content_hash = sha256_text(body)
        dedupe_key = (document_id, content_hash)
        if dedupe_key in seen:
            continue
        seen.add(dedupe_key)

        old = previous.get(document_id)
        # A scheduled GitHub Actions refresh starts from a clean checkout, so
        # its local SQLite registry is absent. The versioned source corpus
        # carries the last committed metadata and can seed that registry.
        if old is None and metadata.get("document_id") == document_id and metadata.get("content_hash"):
            try:
                seeded_version = int(metadata.get("document_version", 0))
            except (TypeError, ValueError):
                seeded_version = 0
            if seeded_version > 0:
                old = {
                    "content_hash": metadata["content_hash"],
                    "document_version": seeded_version,
                    "last_successful_fetch": metadata.get("last_successful_fetch"),
                    "last_changed": metadata.get("last_changed", checked_at),
                    "etag": metadata.get("etag"),
                    "last_modified": metadata.get("last_modified"),
                }
        changed = old is None or old["content_hash"] != content_hash
        version = (int(old["document_version"]) + 1) if old and changed else (int(old["document_version"]) if old else 1)
        fetched_at = metadata.get("fetched_at") or (old["last_successful_fetch"] if old else None) or checked_at
        last_checked = metadata.get("last_checked") or metadata.get("fetched_at") or checked_at
        last_changed = checked_at if changed else old["last_changed"]
        metadata.update({
            "document_id": document_id,
            "document_version": version,
            "source_url": source,
            "document_title": title,
            "content_hash": content_hash,
            "last_checked": last_checked,
            "last_successful_fetch": fetched_at,
            "last_changed": last_changed,
            "etag": metadata.get("etag") or (old["etag"] if old else None),
            "last_modified": metadata.get("last_modified") or (old["last_modified"] if old else None),
        })
        document.metadata = metadata
        prepared.append(document)
        records.append({
            "document_id": document_id,
            "source": source,
            "title": title,
            "source_type": source_type,
            "content_hash": content_hash,
            "document_version": version,
            "last_checked": last_checked,
            "last_successful_fetch": fetched_at,
            "last_changed": last_changed,
            "etag": metadata.get("etag") or (old["etag"] if old else None),
            "last_modified": metadata.get("last_modified") or (old["last_modified"] if old else None),
            "active": 1,
            "last_ingestion_status": "indexed",
            "metadata_json": json.dumps({k: v for k, v in metadata.items() if k not in {"content_hash"}}, ensure_ascii=False, sort_keys=True, default=str),
        })
    return prepared, records


def attach_chunk_ids(chunks, indexed_at: str | None = None):
    indexed_at = indexed_at or utc_now()
    chunk_rows = []
    ordinals = {}
    for chunk in chunks:
        metadata = dict(chunk.metadata or {})
        document_id = str(metadata.get("document_id") or "")
        ordinal = ordinals.get(document_id, 0)
        ordinals[document_id] = ordinal + 1
        content_hash = sha256_text(str(chunk.page_content))
        chunk_id = sha256_text(f"{document_id}\0{ordinal}\0{content_hash}")
        metadata.update({"chunk_id": chunk_id, "chunk_content_hash": content_hash, "indexed_at": indexed_at})
        chunk.metadata = metadata
        chunk_rows.append({
            "chunk_id": chunk_id,
            "document_id": document_id,
            "document_version": int(metadata.get("document_version", 1)),
            "content_hash": content_hash,
            "active": 1,
            "indexed_at": indexed_at,
        })
    return chunk_rows


def commit_registry(database_path: Path, document_records, chunk_records) -> None:
    """Commit the metadata for a validated and activated full index build."""
    initialize_registry(database_path)
    with sqlite3.connect(database_path) as connection:
        connection.execute("UPDATE documents SET active = 0")
        connection.execute("UPDATE chunks SET active = 0")
        connection.executemany("""
            INSERT INTO documents (
                document_id, source, title, source_type, content_hash, document_version,
                last_checked, last_successful_fetch, last_changed, etag, last_modified, active,
                last_ingestion_status, metadata_json
            ) VALUES (
                :document_id, :source, :title, :source_type, :content_hash, :document_version,
                :last_checked, :last_successful_fetch, :last_changed, :etag, :last_modified, :active,
                :last_ingestion_status, :metadata_json
            ) ON CONFLICT(document_id) DO UPDATE SET
                source=excluded.source, title=excluded.title, source_type=excluded.source_type,
                content_hash=excluded.content_hash, document_version=excluded.document_version,
                last_checked=excluded.last_checked, last_successful_fetch=excluded.last_successful_fetch,
                last_changed=excluded.last_changed, etag=excluded.etag, last_modified=excluded.last_modified,
                active=excluded.active,
                last_ingestion_status=excluded.last_ingestion_status, metadata_json=excluded.metadata_json
        """, document_records)
        connection.executemany("""
            INSERT INTO chunks (chunk_id, document_id, document_version, content_hash, active, indexed_at)
            VALUES (:chunk_id, :document_id, :document_version, :content_hash, :active, :indexed_at)
            ON CONFLICT(chunk_id) DO UPDATE SET
                document_id=excluded.document_id, document_version=excluded.document_version,
                content_hash=excluded.content_hash, active=excluded.active, indexed_at=excluded.indexed_at
        """, chunk_records)
