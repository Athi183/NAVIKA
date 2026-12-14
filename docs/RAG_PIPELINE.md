# NAVIKA RAG pipeline

This document describes the RAG system implemented in this repository: how
campus information is collected, indexed, retrieved, and used by the chat API.
It also documents the refresh safeguards and the current operational
boundaries.

## At a glance

```text
MITS website pages and PDFs ──┐
Saved official-site corpus ───┤
Spatial CSVs ─────────────────┼─> rag/ingest.py
College facts ────────────────┘      │
                                     ├─ extract and normalize documents
                                     ├─ track source versions and hashes
                                     ├─ split into overlapping text chunks
                                     ├─ create BGE embeddings
                                     └─ build, validate, and activate FAISS release
                                                     │
                                             rag/active_index.json
                                                     │
Chat UI -> Flask /api/chat -> interaction preprocessing, NLU, context
                                  │
                                  ├─ FAISS similarity retrieval (up to 8)
                                  ├─ lexical and topic-specific additions
                                  ├─ spatial/place context
                                  └─ LLM answer grounded in assembled context
```

The source corpus currently contains **1,224 JSONL records** in
[`rag/data/official_site_corpus.jsonl`](../rag/data/official_site_corpus.jsonl).
Records contain extracted text plus source metadata. It is a saved snapshot,
not the vector index itself. The index is built locally or in the scheduled
refresh job.

## Building the knowledge index

### 1. Collect and extract source material

[`rag/ingest.py`](../rag/ingest.py) crawls the approved MITS domain using its
sitemap and same-domain links. It honors `robots.txt`, normalizes URLs, skips
non-content assets, and prioritizes important areas such as syllabus,
curriculum, programme, placement, staff, and department pages. It also checks
the syllabus/curriculum index pages for programme pages that may not appear in
the sitemap and follows programme pages' linked PDFs.

HTML may be fetched with Crawl4AI for rendered content, with Requests as a
fallback. The scheduled workflow uses Requests-only mode. HTML extraction
removes site chrome and linearizes tables into readable rows. PDFs are
downloaded and parsed with `pypdf`; scanned or image-only PDFs may not yield
text. The crawl report records failures, empty pages, and PDF extraction
counts.

The pipeline also loads compact spatial facts from selected CSVs and curated
college facts. It does not embed the large raw spatial geometry CSV as thousands
of tiny documents; spatial geometry can be queried through the structured
lookup path instead.

### 2. Preserve and version source documents

The source registry in
[`rag/knowledge_registry.py`](../rag/knowledge_registry.py) assigns each
document a stable identity from its source, title, type, and table number. It
computes SHA-256 over the extracted document text and stores a content hash,
document version, fetch/check timestamps, and HTTP `ETag` / `Last-Modified`
metadata where available. When text changes, the document version increments.
Stable chunk IDs and chunk-content hashes are recorded as well.

Conditional `HEAD` checks are implemented in
[`rag/source_monitor.py`](../rag/source_monitor.py). A `304` or matching
validator can indicate unchanged content; `410` is treated as confirmed
deletion. A `404`, timeout, unsupported `HEAD`, or other error is inconclusive,
so it is not treated as proof that a source was removed. During a partial or
incomplete crawl, previously known documents are retained unless their removal
is confirmed.

These hashes support change detection, provenance, and integrity checks. They
do not replace the document text or embeddings. The scheduled job currently
performs a full crawl and full index build when it runs; it does not update just
the changed vectors in place.

### 3. Split documents into chunks

The text splitter in `rag/ingest.py` uses `RecursiveCharacterTextSplitter`:

- Target size: **800 characters**
- Overlap: **150 characters**
- Preferred split points: blank lines, newlines, sentence spaces, then spaces

So a chunk is a piece of extracted text, often a paragraph or several
sentences—not a fixed number of sentences or words. Recursive splitting tries
the listed boundaries and falls back to smaller boundaries when needed. The
overlap repeats some text between adjacent chunks so information at a boundary
is less likely to become detached from its context. These are character counts,
not model-token counts.

Chunk metadata carries source identity/version and chunk identity/hash. This
preserves the connection from a retrieved passage back to its source.

### 4. Embed and build FAISS

The ingestion and query sides use the same embedding model:
`BAAI/bge-small-en-v1.5`. Each chunk is converted to a vector, and LangChain's
FAISS vector store saves the vectors and their document text/metadata together.

[`rag/index_manager.py`](../rag/index_manager.py) builds each index in a new
staging directory. Before activation it verifies that the FAISS files exist,
reloads the index, checks that document and vector counts match the chunk
count, and writes a release manifest. The manifest includes source/version
metadata and SHA-256 hashes for the FAISS artifacts. The finished release is
then moved into the immutable index directory and the active pointer is
atomically replaced. The registry and source corpus are written after a
successful index activation.

At runtime, `rag/app.py` resolves the active pointer, validates its path and
manifest, checks artifact hashes, and rejects a model mismatch. Earlier releases
remain available for rollback with `rag/manage_index.py`. If a crawl or index
build fails before activation, the old active pointer remains in place. This
protects the last working release from a failed refresh.

## Answering a question

### Request path

1. The frontend sends the user's text to Flask `POST /api/chat`.
2. [`backend/app.py`](../backend/app.py) keeps recent turns and a conversation
   context per session.
3. [`interaction/main.py`](../interaction/main.py) cleans the text, classifies
   intent/entities, and resolves supported follow-ups.
4. The backend finds matching routeable destinations and calls
   [`rag/app.py`](../rag/app.py) with the cleaned question, recent exchanges,
   intent, and place matches.
5. The RAG module retrieves context, builds an evidence-focused prompt, and
   calls the configured chat model.
6. The answer and any destination matches are returned to the frontend. A
   destination can link to the navigation experience; route computation is a
   separate system.

### Retrieval and context assembly

The runtime loads the active FAISS release and exposes a similarity retriever
with `k=8`, so semantic retrieval requests up to eight nearby chunks. For
English follow-ups, retrieval also includes the previous question and at most
the first 300 characters of the previous answer. Malayalam questions are
translated to English for retrieval when possible; the original question is
still used for the answer. Greetings, goodbyes, and help intents skip document
retrieval because they do not need campus facts.

FAISS results are only one part of the prompt. The system can also add:

- Up to three documents found by a simple lexical term match.
- Small, synthesized documents for known topics such as departments and
  contact information, with larger topic-specific additions gated by keywords.
- Structured spatial lookup results from `rag/spatial_lookup.py`.
- Matched destination details from the SQLite place catalog and current
  navigation data.
- Recent conversation turns to interpret references such as “there” or “the
  second one.”

The prompt instructs the language model to answer from the supplied context,
keep candidate or unreviewed spatial information labeled as such, and say
“I couldn't find that information in the available campus data.” when the
context does not support an answer. The chat model defaults to Groq; the shared
adapter in [`interaction/chat_model.py`](../interaction/chat_model.py) also
supports local Ollama for offline deployments. Provider and model availability
are surfaced through the backend readiness endpoint.

## Scheduled refresh

The workflow in
[`refresh-official-site.yml`](../.github/workflows/refresh-official-site.yml)
checks the MITS sitemap daily at 03:19 UTC. It fingerprints sorted sitemap
URLs and their `lastmod` values using SHA-256. If the fingerprint changes, it
runs a full crawl and index build. On the first day of each month, a second
03:41 UTC schedule forces a fuller audit even if the sitemap fingerprint did
not change. A workflow dispatch can also request a forced refresh, and changes
to the workflow or ingestion dependencies trigger one.

Before each scheduled build, the workflow installs refresh dependencies, then
uses `--recrawl --max-pages 1600 --requests-only --retry-skipped-pdfs`. After a
successful build it records the sitemap fingerprint and commits the refreshed
corpus, crawl report, active pointer, and index release to the repository.

The daily check is based on sitemap metadata. A page whose contents change
without a corresponding sitemap URL or `lastmod` change may not trigger that
day's refresh; the monthly forced crawl is the backstop for that case. The
workflow's crawl/index validation is what prevents an incomplete crawl or
invalid FAISS build from replacing the active release.

## Running and maintaining it

Useful commands from the repository root:

```bash
# Build a new index from the saved official-site corpus/cache
python rag/ingest.py

# Fetch current website content, rebuild the corpus, and build a new index
python rag/ingest.py --recrawl

# Refresh the SQLite place catalog after navigation data changes
python rag/build_place_index.py

# Inspect, list, or roll back versioned index releases
python rag/manage_index.py --help
```

Environment variables and examples are in [`rag/.env.example`](../rag/.env.example).
Common deployment paths can be configured with `NAVIKA_INDEX_ROOT`,
`NAVIKA_ACTIVE_INDEX_FILE`, `NAVIKA_REGISTRY_PATH`, and the crawl-cache/report
variables. Use `GROQ_API_KEY` for Groq, or select Ollama as described in
[`OFFLINE_MODE.md`](OFFLINE_MODE.md). Do not put provider secrets in frontend
`VITE_*` variables.

## Important boundaries

- Retrieval returns likely relevant passages, not a guarantee that they answer
  the question. The generation prompt and source metadata help keep answers
  grounded, but generated answers still need evaluation.
- The default chunk settings are character-based. Changing the embedding model
  requires rebuilding the index and keeping the runtime model setting aligned.
- Scanned PDFs need OCR support that is not provided by the current text
  extraction path.
- The scheduled workflow needs internet access and repository write permission.
  Offline deployments use the most recently built local index until an
  administrator synchronizes sources and transfers a validated release.
- RAG place matches can point visitors toward navigation, but the RAG pipeline
  itself does not calculate or certify walking routes.

## Main implementation files

| File | Responsibility |
|---|---|
| [`rag/ingest.py`](../rag/ingest.py) | Crawl, extract, synthesize, chunk, embed, and coordinate an index build |
| [`rag/index_manager.py`](../rag/index_manager.py) | Staging, validation, versioned releases, active pointer, integrity checks, rollback |
| [`rag/knowledge_registry.py`](../rag/knowledge_registry.py) | Stable source/chunk identities, SHA-256 content hashes, version metadata |
| [`rag/source_monitor.py`](../rag/source_monitor.py) | Conditional HTTP source checks and conservative deletion detection |
| [`rag/app.py`](../rag/app.py) | Runtime index loading, retrieval, prompt assembly, answer generation |
| [`interaction/chat_model.py`](../interaction/chat_model.py) | Groq/Ollama provider selection |
| [`backend/app.py`](../backend/app.py) | Chat and readiness API endpoints |
| [`rag/update_official_site.py`](../rag/update_official_site.py) | Sitemap fingerprint and refresh state |
| [`.github/workflows/refresh-official-site.yml`](../.github/workflows/refresh-official-site.yml) | Daily change check and monthly forced refresh |
