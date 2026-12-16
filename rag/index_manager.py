"""Build, validate and atomically activate immutable FAISS index releases."""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import tempfile
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

if os.name == "nt":
    import msvcrt
else:
    import fcntl

def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _atomic_json(path: Path, value: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary_name = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(value, stream, ensure_ascii=False, indent=2, sort_keys=True)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary_name, path)
    finally:
        if os.path.exists(temporary_name):
            os.unlink(temporary_name)


@contextmanager
def ingestion_lock(index_root: Path):
    """Prevent overlapping ingestion runs on Windows and Unix backends."""
    index_root.mkdir(parents=True, exist_ok=True)
    lock_path = index_root / ".ingest.lock"
    # msvcrt locks a byte range and requires the byte to exist. Binary append
    # mode also avoids text-mode offsets changing on Windows.
    with lock_path.open("a+b") as stream:
        if os.name == "nt":
            stream.seek(0, os.SEEK_END)
            if stream.tell() == 0:
                stream.write(b"\0")
                stream.flush()
            stream.seek(0)
        try:
            if os.name == "nt":
                msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                fcntl.flock(stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except (BlockingIOError, OSError) as error:
            raise RuntimeError("Another knowledge-base build is already running.") from error
        try:
            yield
        finally:
            if os.name == "nt":
                stream.seek(0)
                msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(stream.fileno(), fcntl.LOCK_UN)


def build_and_activate(
    chunks,
    embeddings,
    *,
    index_root: Path,
    embedding_model: str,
    document_records: list[dict],
    source_summary: dict | None = None,
    active_pointer_path: Path | None = None,
) -> dict:
    """Build in a staging directory, validate, then atomically switch pointer."""
    from langchain_community.vectorstores import FAISS

    index_root = Path(index_root).resolve()
    index_root.mkdir(parents=True, exist_ok=True)
    build_time = datetime.now(timezone.utc)
    build_id = build_time.strftime("%Y%m%dT%H%M%S%fZ")
    staging = Path(tempfile.mkdtemp(prefix=f".staging-{build_id}-", dir=index_root))
    final_path = index_root / build_id
    pointer_path = Path(active_pointer_path or index_root.parent / "active_index.json").resolve()
    try:
        vectorstore = FAISS.from_documents(chunks, embeddings)
        vectorstore.save_local(str(staging))
        required = (staging / "index.faiss", staging / "index.pkl")
        if not all(path.is_file() and path.stat().st_size > 0 for path in required):
            raise RuntimeError("FAISS build did not produce complete index files.")

        loaded = FAISS.load_local(
            str(staging),
            embeddings,
            allow_dangerous_deserialization=True,
        )
        docstore_size = len(loaded.docstore._dict)
        vector_count = int(loaded.index.ntotal)
        if docstore_size != len(chunks) or vector_count != len(chunks):
            raise RuntimeError(
                f"Index validation mismatch: {docstore_size} documents and {vector_count} vectors for {len(chunks)} chunks."
            )

        manifest = {
            "schema_version": 1,
            "build_id": build_id,
            "built_at": build_time.isoformat(),
            "document_count": len(document_records),
            "chunk_count": len(chunks),
            "embedding_model": embedding_model,
            "source_count": len({record["source"] for record in document_records}),
            "source_summary": source_summary or {},
            "files": {path.name: {"sha256": _sha256(path), "bytes": path.stat().st_size} for path in required},
            "documents": [
                {key: record[key] for key in (
                    "document_id", "source", "title", "source_type", "content_hash", "document_version",
                    "last_checked", "last_successful_fetch", "last_changed", "etag", "last_modified",
                )}
                for record in document_records
            ],
        }
        _atomic_json(staging / "manifest.json", manifest)
        os.replace(staging, final_path)
        try:
            index_reference = {"relative_path": str(final_path.relative_to(pointer_path.parent))}
        except ValueError:
            index_reference = {"absolute_path": str(final_path)}
        pointer = {"schema_version": 1, "build_id": build_id, **index_reference}
        _atomic_json(pointer_path, pointer)
        return {"path": final_path, "manifest": manifest, "pointer": pointer}
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        raise


def resolve_active_index(rag_dir: Path, explicit_path: str | None = None, active_pointer_path: Path | None = None):
    """Resolve the active, trusted index; validate pointer and artifact hashes."""
    rag_dir = Path(rag_dir).resolve()
    if explicit_path:
        return Path(explicit_path).expanduser().resolve(), None

    pointer_path = Path(active_pointer_path or os.environ.get("NAVIKA_ACTIVE_INDEX_FILE", rag_dir / "active_index.json")).expanduser().resolve()
    if pointer_path.is_file():
        pointer = json.loads(pointer_path.read_text(encoding="utf-8"))
        if pointer.get("relative_path"):
            relative = Path(pointer["relative_path"])
            if relative.is_absolute() or ".." in relative.parts:
                raise ValueError("Active index pointer must not contain an absolute or parent-traversal path.")
            index_path = (pointer_path.parent / relative).resolve()
            if pointer_path.parent.resolve() not in index_path.parents:
                raise ValueError("Active index pointer resolves outside its trusted directory.")
        elif pointer.get("absolute_path"):
            index_path = Path(pointer["absolute_path"]).expanduser().resolve()
            allowed_root = Path(os.environ.get("NAVIKA_INDEX_ROOT", rag_dir / "indexes")).expanduser().resolve()
            if allowed_root not in index_path.parents:
                raise ValueError("Absolute active index is outside NAVIKA_INDEX_ROOT.")
        else:
            raise ValueError("Active index pointer has no index path.")
        manifest_path = index_path / "manifest.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        if manifest.get("schema_version") != 1:
            raise ValueError("Active index manifest version is unsupported.")
        if manifest.get("build_id") != pointer.get("build_id"):
            raise ValueError("Active index pointer and manifest build IDs do not match.")
        files = manifest.get("files", {})
        if not {"index.faiss", "index.pkl"}.issubset(files):
            raise ValueError("Active index manifest is missing required FAISS artifacts.")
        for name, file_info in files.items():
            if Path(name).name != name:
                raise ValueError("Active index manifest contains an unsafe artifact path.")
            path = index_path / name
            if not path.is_file() or _sha256(path) != file_info.get("sha256"):
                raise ValueError("Active index artifact failed manifest integrity validation.")
        return index_path, manifest

    legacy_path = rag_dir / "vectorstore"
    if (legacy_path / "index.faiss").is_file() and (legacy_path / "index.pkl").is_file():
        return legacy_path, None
    raise FileNotFoundError("No active FAISS index is available. Build or restore a knowledge-base release.")


def rollback_active_index(rag_dir: Path, build_id: str, index_root: Path | None = None, active_pointer_path: Path | None = None) -> dict:
    """Activate a previous validated release by build ID."""
    rag_dir = Path(rag_dir).resolve()
    if Path(build_id).name != build_id or build_id in {".", ".."}:
        raise ValueError("Build ID must be a single directory name.")
    index_root = Path(index_root or os.environ.get("NAVIKA_INDEX_ROOT", rag_dir / "indexes")).expanduser().resolve()
    target = index_root / build_id
    manifest_path = target / "manifest.json"
    if not manifest_path.is_file():
        raise FileNotFoundError(f"Index release not found: {build_id}")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("schema_version") != 1 or manifest.get("build_id") != build_id:
        raise ValueError("Requested rollback release has an invalid manifest.")
    files = manifest.get("files", {})
    if not {"index.faiss", "index.pkl"}.issubset(files):
        raise ValueError("Requested rollback release is missing required FAISS artifacts.")
    for name, file_info in files.items():
        if Path(name).name != name:
            raise ValueError("Rollback manifest contains an unsafe artifact path.")
        path = target / name
        if not path.is_file() or _sha256(path) != file_info.get("sha256"):
            raise ValueError("Requested rollback index failed manifest integrity validation.")
    pointer_path = Path(active_pointer_path or os.environ.get("NAVIKA_ACTIVE_INDEX_FILE", rag_dir / "active_index.json")).expanduser().resolve()
    try:
        index_reference = {"relative_path": str(target.relative_to(pointer_path.parent))}
    except ValueError:
        index_reference = {"absolute_path": str(target)}
    pointer = {"schema_version": 1, "build_id": build_id, **index_reference}
    _atomic_json(pointer_path, pointer)
    return pointer
