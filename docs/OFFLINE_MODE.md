# NAVIKA online and offline modes

NAVIKA can use the same Flask, SQLite, FAISS, and browser-side navigation architecture in two runtime modes. Set `NAVIKA_LLM_PROVIDER` to choose the answer model provider.

## Cloud mode

- Set `NAVIKA_LLM_PROVIDER=groq` and configure `GROQ_API_KEY`.
- Chat classification and answer generation use Groq and need internet access.
- The frontend, route graph, and local FAISS index are still local to the application deployment.

## Local/offline mode

1. Install Ollama on the computer or server that runs the Flask backend.
2. While internet is available, download a multilingual model, for example `ollama pull qwen3:4b`.
3. Build a FAISS release and cache the embedding model while internet is available. The first knowledge-base build can use the saved crawl cache; it does not have to re-crawl the website.
4. Download the Malayalam VITS TTS checkpoint and Whisper model before disconnecting if those functions are needed. Python kiosk STT switches to local Whisper transcription when offline mode is enabled.
5. Set `NAVIKA_LLM_PROVIDER=ollama`, `NAVIKA_LOCAL_LLM_MODEL=qwen3:4b`, and `NAVIKA_OFFLINE_MODE=true` in `rag/.env`.
6. Run Ollama and the Flask API on the campus machine. Phones must be able to reach the frontend and API over a local network to use live chat; the QR code carries route parameters, not the whole app or map.

Ollama lists the `qwen3:4b` model at roughly 2.5 GB of model weights; runtime memory use is higher. The appropriate model depends on the machine and the quality/latency expected. See the [Ollama model listing](https://ollama.com/library/qwen3:4b).

## What works without internet after setup

- Indoor/outdoor route calculation and 3D navigation data, after the app shell and route data have been cached in the browser. The route graph still contains candidate, unverified walkability data; caching does not make the route physically verified.
- Text chat and RAG, when the local Ollama service, FAISS release, embedding model, and source data are available locally.
- Malayalam TTS, when its model files are already cached locally.
- SQLite place lookup and static campus directories.

The production service worker caches the app shell, built JavaScript/CSS, navigation graphs, floor geometry, and campus map data. It records whether any of those files failed to cache and NAVIKA shows a status message. Keep the page open after the first online visit until the service worker controls the page and setup completes; reload once if needed. A phone must visit the app at least once before it loses internet, or use a reachable local web server. QR links contain route parameters, not the app or map data.

The service worker intentionally does not cache `/api/*`. This prevents old chat answers, closures, health checks, or speech responses from being presented as current. Offline route calculation and 3D maps run in the browser from cached static data. Chat requires a reachable backend; offline chat requires the local Flask/RAG/Ollama stack and its files to be installed on the host. The kiosk and phone need a shared local network to reach a campus-hosted backend. A normal LAN IP over plain HTTP may not qualify as a secure browser context for service workers, microphone, or some device APIs; production local deployments should use a trusted HTTPS origin.

## Still not fully offline

- Website monitoring and fetching changed pages/PDFs need internet at synchronization time. Offline runtime uses the last successfully built knowledge-base release.
- Browser Web Speech recognition can use a browser/vendor speech service. The current website voice-input path is not replaced by local transcription in this stage; use text input offline. The Python kiosk STT path uses local Whisper when offline mode is enabled. Malayalam transcription quality and speed depend on the selected cached Whisper model and hardware; validate it on the target device before relying on it.
- Cloud mode necessarily depends on Groq and internet. Local mode is the no-external-LLM option, but it still needs a reachable local backend and preinstalled model/index files.
- Malayalam voice quality should be checked locally with the installed VITS checkpoint; cache presence and audio output are machine-specific.
- Offline QR navigation cannot bootstrap a never-before-opened app. The phone needs a cached app or a reachable local web server before scanning the route QR.

## Updating while offline

Source checks cannot discover new website content without a connection. An administrator can synchronize sources and build a new versioned index while connected, then transfer the validated `rag/indexes/<build_id>` release and `rag/active_index.json` plus the registry database to the campus host. The active release stays available until a new one is validated and activated. To refresh on a schedule, configure an external scheduler to run `python rag/ingest.py --recrawl` while connected; NAVIKA does not install or manage that schedule itself.
