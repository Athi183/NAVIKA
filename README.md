# NAVIKA

NAVIKA is a campus information assistant and indoor navigation prototype for
MITS. The kiosk frontend lets visitors browse campus information, explore
interactive 3D campus and building views, choose a destination, and receive a
route preview with turn instructions. A QR link can hand that route to a phone.
The Flask backend powers the assistant, directory lookups, Malayalam speech,
and staff-managed route closures.

> **Project status:** the application and route graphs are working prototypes.
> A manual floor-plan review workflow records selected room/corridor paths,
> but the reviewed graph is still partial: the latest audit has 7 room entrances
> connected, 117 of 124 room nodes unconnected, and zero validated room-to-room
> pairs. Route geometry, connector positions, and travel-time assumptions still
> need review before directions should be treated as authoritative. Phone
> guidance does not provide precise indoor GPS positioning.

## Architecture

```mermaid
flowchart TB
  subgraph Authoring[Building data preparation — offline]
    CAD[DXF / IFC / PDF / OSM sources]
    Scripts["Python processing scripts<br/>ezdxf · IfcOpenShell · NumPy · SciPy · Shapely"]
    Review[Review images, audits, destination metadata]
    RuntimeData["Generated JSON / PNG / CSV<br/>frontend/public/data · data/navigation"]
    CAD --> Scripts --> Review --> RuntimeData
  end

  subgraph Browser[Visitor browser — React / Vite]
    UI["Home · Ask NAVIKA · Navigation<br/>Directories · Mobile route · Staff closures"]
    Scene["Three.js / React Three Fiber<br/>Campus and 3D floor visualizations"]
    Graph["Frontend route service<br/>walkable graph · Dijkstra · route steps"]
    QR["QR route handoff<br/>/route?to=..."]
    PWA["Service worker<br/>cached app shell and map assets"]
    UI --> Scene
    UI --> Graph
    Graph --> Scene
    Graph --> QR
  end

  subgraph Review[Graph review — manual, floor-plan based]
    ReviewUI["Walkable connection reviewer<br/>Ground Floor through Floor 6"]
    ReviewManifest["walkable_connections_review.json<br/>reviewed doors and CAD paths"]
    ReviewUI --> ReviewManifest
  end

  subgraph API[Flask API — Gunicorn in container for deployment]
    Endpoints["/health · /ready · chat · TTS · directories<br/>closures · reset"]
    Interaction["Query preprocessing · NLU<br/>conversation context"]
    RAG[LangChain retrieval · embeddings · FAISS]
    Groq[Groq hosted or local Ollama model]
    SQLite[(SQLite destination catalog)]
    ClosureFile[(Local JSON closure state)]
    Endpoints --> Interaction --> RAG --> Groq
    Endpoints --> SQLite
    Endpoints --> ClosureFile
  end

  RuntimeData --> Browser
  ReviewManifest --> Scripts
  UI <-->|HTTPS JSON / audio| Endpoints
  QR --> Phone["Phone route page<br/>step progression · GPS outdoors · motion indoors"]
```

The diagram separates **runtime** from **data preparation**. The browser loads
the generated geometry and route graph as static files. It calculates walking
routes itself; the Flask service is not the route-calculation server. The
backend handles assistant and administration APIs. Python graph and CAD tools
are used to produce and inspect data, while the current kiosk route service is
JavaScript.

## What the application contains

- **Kiosk and information pages:** home, Ask NAVIKA, navigation, admissions,
  departments, placements, and teacher/faculty lookup.
- **3D views:** campus context, M. George Block floors, and Ramanujan Block
  floors. Three.js and React Three Fiber render room colors, walls, floor
  plates, labels, connector shafts, and route overlays from processed assets.
- **Indoor/outdoor route preview:** select a destination and view the route
  from the kiosk, including building/floor transitions, instructions, distance,
  and an estimated time based on configured assumptions.
- **Phone handoff:** a QR code opens a focused phone route page. It carries a
  destination and route options in a time-limited URL. Phone progress can use
  motion sensors where supported; GPS is used outdoors only. Indoor phone
  positioning is not survey-grade or guaranteed.
- **Offline browser mode:** the production service worker pre-caches the app
  shell, JavaScript/CSS bundles, navigation graphs, floor geometry, and campus
  map data. A cache-status banner reports incomplete setup. The phone must have
  opened the app while online, or reach a local web server, before scanning a
  QR route offline. The worker does not cache backend API responses.
- **Route closures:** the staff page can mark an area, shaft, or inter-building
  link closed. Routing can avoid closures and has an emergency exit route mode.
  Updating closures requires a backend and the staff key.
- **Assistant:** campus questions use semantic retrieval and a Groq model by
  default, with local Ollama available for disconnected deployments. English
  browser speech and server-generated Malayalam audio use separate paths.

## Navigation and spatial data

### Runtime route calculation

`frontend/src/services/mgeorgeRoute.js` loads building and floor configuration,
walkable floor graphs, walls, and room/destination metadata from
`frontend/public/data/MGeorge_nav/` and `frontend/public/data/Ramanujan_nav/`.
For a chosen start and destination it runs Dijkstra over the generated graph,
then assembles per-floor route legs, connector transitions, turn instructions,
route drawing geometry, and an estimated duration. The data includes M. George
Block, Ramanujan Block, and modeled outdoor campus paths, but coverage and
verification vary. The manual review graph described below is not yet wired as
the visitor app's runtime graph.

Route options include step-free routing and evacuation routing. Travel-time
values use assumptions such as walking speed, stair time, lift wait, and lift
ride time; they are estimates, not measurements of a particular visitor or
live lift service. Connector availability is represented in the building data.

The phone URL is generated by the frontend and opens `/route`. It contains the
destination, selected options, and an expiry time. Indoor route steps may be
advanced with supported phone motion sensors or manually. On HTTPS, outdoor
GPS may help progress along a campus route. The system does not use indoor GPS,
Bluetooth beacons, UWB, or a surveyed indoor positioning network.

### How the graph data is built

1. Original drawings and models are kept as source material under
   `data/original_sources/` where licensing and repository policy allow.
2. Python scripts parse drawing/model geometry and produce reviewable walls,
   room regions, labels, floor outlines, candidate walkable space, and graph
   files. The M. George graph builder rasterizes obstacles, opens detected
   doors, finds connected walkable areas, and reduces them to corridor
   centerline nodes and edges.
3. Destination metadata in `data/navigation/`, floor connector mappings, and
   reviewed geometry feed the generated runtime files in
   `frontend/public/data/`.
4. The browser loads these assets and builds routes at runtime. Navigation does
   not require the original DXF or IFC file to be parsed in the browser.

The outputs include `building.json`, per-floor `*_walkable_graph.json`,
`*_walls.json`, `*_rooms.json`, room textures/previews, and campus context files
such as `site_graph.json`, `campus_massing.json`, `campus_osm.json`, and terrain
data when present. Ramanujan's detailed source geometry is maintained in
`ramanujan-viewer/public/data/`; the kiosk syncs its `Ramanujan_F*` files and
floor slab data before development and production builds.

The spatial data falls into three useful groups:

- **Geometric:** wall segments, room outlines/regions, coordinates, floor
  footprints, elevations, and campus outlines. Most runtime geometry is JSON;
  some room color textures and review previews are PNG.
- **Semantic:** destination IDs, room names, categories, floor names, and
  source/confidence metadata. These are attached to generated room/place data
  and hand-reviewed files under `data/navigation/`.
- **Topological:** corridor/walkable nodes, edges, doors/access points,
  connector shafts, and links between floors/buildings. These are graph JSON
  files consumed by the browser's route service.

Spatial CSV exports are used as review/RAG documents when included in the
ingestion corpus; the runtime router reads the graph JSON, not the CSV exports.

### Manual walkable-connection review

The repository includes a browser-based review tool for the Ramanujan Block
plans, covering Ground Floor and Floors 1–6. Start the frontend and open
[`/review/walkable-connections.html`](http://localhost:5173/review/walkable-connections.html).
The tool lets a reviewer mark a doorway, select the room or connector it
serves, place a corridor point, trace a path, and save or download the review
manifest. It checks traced path segments against extracted wall geometry, but a
reviewer must still confirm the opening and its connectivity against the plan.

The review manifest is
[`backend/navigation/walkable_connections_review.json`](backend/navigation/walkable_connections_review.json).
The graph generator combines its explicitly verified entries with the
vertical-connector data and writes `public/data/campus_walkable_graph.json` and
`public/data/campus_walkable_graph_review.json` at the repository root. These
root-level review outputs are audit artifacts; they are not automatically the
same graph as the kiosk's `frontend/public/data/*_walkable_graph.json` runtime
assets. Regenerating or editing one does not, by itself, update the visitor
app's graph.

Current audit snapshot: the generated graph has 171 nodes and 136 edges,
including vertical connector edges. Twelve reviewed walking connections
produce 16 directed walking edges; seven of 124 room nodes have verified
entrances, 117 room nodes remain unconnected, and zero complete room-to-room
pairs are validated. The graph also lists rejected paths, including segments
that intersect walls. Therefore the reviewer helps build and audit the source
graph, but end-to-end room navigation is not yet ready. Rebuild and inspect the
graph after reviewing connections; do not treat a successful geometry check as
proof of a usable route.

Review and regeneration commands, data policy, and route query examples are in
[`backend/navigation/README.md`](backend/navigation/README.md).

**Review matters:** a generated connection is only as accurate as the source
plan, layer interpretation, alignment, door detection, connector mapping, and
human review. Some alignments and bridge dimensions remain estimates. Review
the route documentation and generated audits before presenting routes as
real-world directions.

## Assistant, RAG, and APIs

### Assistant request flow

1. The React frontend sends a typed question to `POST /api/chat`.
2. `interaction/` cleans the query, identifies intent/entities, and maintains
   short follow-up context for that browser session.
3. `rag/place_lookup.py` checks the SQLite destination catalog for relevant
   places so the UI can offer route links.
4. `rag/app.py` retrieves relevant college information from a FAISS index using
   sentence-transformer embeddings, then calls the configured Groq or local
   Ollama model to write an answer.
5. The frontend displays the answer and any matched place cards or routes.

The source corpus is versioned as JSONL at
`rag/data/official_site_corpus.jsonl`; each record retains its source URL and
extraction metadata. The FAISS index is built as a versioned artifact under
`rag/indexes/` (ignored by Git). Each build is validated before
`rag/active_index.json` is switched, and previous releases remain available for
rollback. A legacy `rag/vectorstore/` index remains a migration fallback. The
index must be built or securely supplied before full RAG answers are available.
Use `/api/health` for process liveness and `/api/ready` to check embeddings,
FAISS, and the configured model.

For document identities, source URLs, content hashes, document/chunk versions,
index release manifests, validation, activation, and rollback, see the
dedicated [RAG pipeline guide](docs/RAG_PIPELINE.md). The knowledge base uses
local files and a SQLite place catalog; this repository does not configure a
hosted PostgreSQL or hosted vector database.

The `Refresh official MITS RAG data` GitHub Actions workflow checks the sitemap
daily at **03:19 UTC (08:49 India time)** and runs a forced full refresh on the
first of each month at **03:41 UTC (09:11 India time)**. It can also be started
manually. When the sitemap changes or a forced run is requested, it crawls up
to 1,600 pages, validates and builds a versioned FAISS release, records the
crawl state, and pushes the refreshed corpus, crawl report, active pointer,
and index artifacts to `main` using the workflow's `contents: write`
permission. The daily check depends on sitemap URLs and `lastmod`; the monthly
refresh is a backstop for content edits not reflected there. A successful
GitHub refresh does **not** automatically transfer the index to a separately
hosted campus computer. Index paths are controlled by `NAVIKA_INDEX_ROOT` and
`NAVIKA_ACTIVE_INDEX_FILE`; deployments must make the release available to the
backend runtime.
The SQLite file at `rag/data/spatial/navika_places.db` is a generated local
catalog for place lookup, not a hosted PostgreSQL database. Rebuild it after
changing place/navigation data. There is no PostgreSQL service in this project.

### Flask endpoints

| Endpoint | Purpose |
|---|---|
| `GET /api/health` | Health check for the API container |
| `GET /api/ready` | Readiness check for the RAG index, embeddings, and model provider |
| `POST /api/chat` | Process a question, retrieve an answer, and return matched place IDs |
| `POST /api/tts/malayalam` | Return Malayalam speech as WAV audio |
| `GET /api/faculty` | Return faculty directory data |
| `GET /api/placements` | Return placement data |
| `GET /api/departments` | Return department data |
| `POST /api/reset` | Clear the current in-memory chat context for a session |
| `GET /api/closures` | Read closure/emergency state |
| `POST /api/closures` | Save closure/emergency state when `NAVIKA_STAFF_KEY` is configured |

There is no Flask `/route` API used by the current kiosk. The older Python
navigation modules contain graph utilities, algorithms, generators, review
tools, and experiments; the production-style browser route flow is based on
generated JSON and frontend Dijkstra.

## Technology stack and storage

| Area | Technologies | Role |
|---|---|---|
| Kiosk frontend | React, JavaScript, Vite, React Router, Tailwind CSS | Pages and responsive UI |
| 3D | Three.js, React Three Fiber, Drei | Campus/building scenes, floors, route overlays |
| QR and page content | `qrcode.react`, `react-markdown`, `remark-gfm`, Lucide | QR links, formatted answers, icons |
| API | Python, Flask, Flask-CORS; Gunicorn in deployment | Assistant, directory, TTS and closure endpoints |
| Query understanding | Python preprocessing, NLU, conversation context; Groq client | Intent/entity extraction and follow-ups |
| RAG | LangChain, sentence-transformers, FAISS; Groq or Ollama | Retrieval and cloud or local answer generation |
| Navigation | JavaScript Dijkstra at runtime; Python NetworkX/graph utilities in tools | Walkable graph routing and data analysis |
| Offline web app | Service Worker, Cache API, Web App Manifest | Cache the production frontend and navigation assets on a device |
| Automation | GitHub Actions, Python | Scheduled official-site corpus and FAISS refresh |
| Spatial processing | Python, ezdxf, IfcOpenShell, NumPy, SciPy, Shapely, trimesh, Matplotlib | Convert/review architectural data |
| Data formats | JSON, CSV, PNG, SQLite, FAISS artifacts | Runtime geometry, metadata, exports, retrieval |

There is no central production database configured. Runtime floor/route assets
are static JSON files. SQLite and FAISS are local generated files. Chat context
is stored in backend process memory. Closure state is stored in a JSON file by
default. Those last two choices are fine for a single-process demo, but they
reset on restart and are not shared between multiple replicas.

## Online, local, and offline operation

NAVIKA has two model-provider modes. **Cloud mode** uses Groq and requires
internet for answers. **Local mode** uses Ollama on the computer running the
backend and can answer without internet only after the model, embedding model,
FAISS release, source corpus, and any required speech models have been
installed locally. `NAVIKA_OFFLINE_MODE=true` makes the RAG runtime use local
model files only; it does not download or provision them.

The documented `qwen3:4b` Ollama model is an example, not a hardware guarantee.
Its weight-file size is not the total RAM required while answering; the model,
backend, operating system, and prompt context all consume memory. Benchmark
response speed and memory use on the intended campus host, and use a smaller
quantized model if that machine cannot run the selected model reliably.

The browser can calculate routes and render 3D views offline once the production
site has been loaded and its service-worker cache is complete. API calls are
intentionally network-only: chat, live closures, staff updates, and server
speech need a reachable backend. A campus-hosted backend can be reached by
phones over the local network while internet is unavailable, but a phone still
needs a cached app or local site origin to open a QR link. Browser speech
recognition may depend on a browser/vendor service, so typed questions are the
reliable offline input unless local speech recognition has been configured.
See [`docs/OFFLINE_MODE.md`](docs/OFFLINE_MODE.md) for setup and hardware
considerations.

Offline caching does not certify routes: the room-to-room graph is incomplete
and the remaining geometry and connector links need human review.

## Repository map

```text
NAVIKA_MAIN_PROJECT/
├── README.md, amplify.yml, Dockerfile, requirements-deploy.txt
├── frontend/                    React/Vite visitor and kiosk application
│   ├── src/pages/                Home, assistant, navigation, phone, staff, directories
│   ├── src/components/navigation/ 2D/3D scenes, route UI, steps, connectors
│   ├── src/services/             Chat, route, closure, tracking, and presentation logic
│   ├── src/data/                 Demo data and candidate/reference datasets
│   ├── public/data/              Runtime geometry, graph, labels, textures, campus data
│   └── scripts/sync-ramanujan-data.mjs
├── ramanujan-viewer/             Separate React/TypeScript Ramanujan 3D viewer and source data
├── backend/                      Flask API, closure persistence, Python navigation utilities
│   └── navigation/               Graph models, Dijkstra/A*, review tooling and tests
├── interaction/                  Text preprocessing, NLU, context, STT/TTS modules
├── rag/                          Crawling/ingestion, FAISS RAG, SQLite place lookup
├── scripts/                       DXF/IFC processing, graph generation, terrain/massing
├── data/
│   ├── original_sources/         Supplied CAD/BIM/PDF/OSM sources
│   ├── navigation/               Reviewed destination and connector configuration
│   ├── college/                  Curated college facts
│   └── campus_levels/, campus_demo/ Supporting campus data and older demos
├── inspection_navigation/         Generated previews and audits for review
├── public/                        Root-level manual-review page and graph audit outputs
├── knowledge_base/                Assistant source inventory/material
└── docs/                          Architecture, navigation, handoff, deployment guides
```

Keep `interaction/` and `rag/` at the repository root: imports and data paths
are resolved relative to these directories. The original source plans are
inputs to the processing workflow; the kiosk consumes generated assets.

## Run locally

### Prerequisites

- Node.js 20.19+ or 22.12+ and npm (required by the locked Vite release).
- Python 3.12 recommended for the pinned API/RAG and spatial-processing stack.
- Chrome or Edge recommended for browser speech features and WebGL.
- Either a Groq API key or a preloaded local Ollama model, plus a generated
  FAISS index, for live assistant responses. See `rag/.env.example`.

### Frontend

```bash
cd frontend
npm ci
npm run dev
```

Open the URL printed by Vite, normally `http://localhost:5173`. The predev
script syncs Ramanujan viewer data into the kiosk's public folder. Production
build (the service worker and offline cache are enabled in production builds,
not the Vite development server):

```bash
npm run build
npm run preview
```

### Backend

From the repository root, install the combined development and spatial tools:

```bash
python3 -m venv .venv
source .venv/bin/activate       # Windows: .venv\Scripts\activate
pip install -r requirements.txt
```

Choose the Groq or Ollama provider in an untracked `rag/.env` file using
`rag/.env.example`. For disconnected operation, pre-download the local models,
build the FAISS release, and set `NAVIKA_LLM_PROVIDER=ollama` plus
`NAVIKA_OFFLINE_MODE=true`. Then run:

```bash
python backend/app.py
```

The API listens on port 8000 by default. Check
`http://localhost:8000/api/health` for liveness and `/api/ready` for model/index
readiness.
For the frontend's chat, directory, TTS, and closure API calls, set
`VITE_API_BASE_URL` to the backend origin. The Vite server also has a `/api`
development proxy; `NAVIKA_BACKEND_URL` changes its target. Never put private
keys in a `VITE_*` variable: Vite publishes those values in the browser bundle.

### Frontend environment values

Create `frontend/.env.local` as needed (do not commit it):

```env
# Backend origin for chat, directory, TTS and closure API calls.
VITE_API_BASE_URL=http://localhost:8000

# Force demo chat even if an API URL is set. Set false for live chat.
VITE_ENABLE_CHAT_DEMO_MODE=false

# Optional base address for QR links when the kiosk itself is opened via localhost.
VITE_NAVIKA_BASE_URL=http://192.168.1.20:5173

# Optional kiosk inactivity timeout in milliseconds.
VITE_NAVIKA_KIOSK_IDLE_MS=120000
```

For phone scanning during local development, set `VITE_NAVIKA_BASE_URL` to a
LAN address reachable from the phone, not `localhost`; the phone and kiosk
computer must be on the same network. Deployed QR links normally use the
website's own HTTPS origin.

## Data generation and maintenance

Install the full Python requirements before processing CAD/BIM files:

```bash
pip install -r requirements.txt
```

The relevant scripts include:

| Script | Main output or use |
|---|---|
| `scripts/build_mgeorge_nav_graph.py` | M. George walkable graph, walls, rooms and review outputs |
| `scripts/build_ramanujan_nav_graph.py` | Ramanujan floor route data and bridge connection to M. George |
| `scripts/build_campus_nav_graph.py` | Outdoor campus paths and graph data |
| `scripts/build_campus_massing.py` | Campus building massing/floor outlines |
| `scripts/build_campus_osm.py` | OpenStreetMap campus layer and coordinate support |
| `scripts/build_campus_terrain.py` | Campus terrain surface from measured elevation data |
| `scripts/extract_floor_walls.py` | Wall geometry from floor source drawings |
| `scripts/generate_floor_regions.py` | Room region/floor color geometry |
| `scripts/generate_floor_slab_footprints.py` | Floor plate footprints for stacked views |
| `rag/build_place_index.py` | Rebuild SQLite place catalog from route data |
| `rag/ingest.py` | Crawl/assemble assistant sources and build the FAISS vector index |

Example M. George graph generation and preview:

```bash
python scripts/build_mgeorge_nav_graph.py \
  --preview inspection_navigation/mgeorge_floor01_walkable_preview.png
```

After changing destination/graph data, rebuild the SQLite catalog. If the
assistant should retrieve the changed spatial CSV data, rebuild the RAG index
as well:

```bash
python rag/build_place_index.py
python rag/ingest.py
# Add --recrawl to fetch updated college website content before indexing.
```

The RAG builder resolves its cache and output paths from the repository files,
not the shell's current directory. It uses the saved crawl cache by default;
`--recrawl` checks known sources with ETag/Last-Modified when supported and
fetches pages without usable validators. Temporary failures and ordinary 404s
do not delete old indexed content; only a confirmed HTTP 410 deactivates a
source. It currently builds a complete new FAISS release from the active
documents, validates it, then atomically activates it. This favors safe
replacement over in-place FAISS mutation.

```bash
python rag/ingest.py --recrawl
python rag/manage_index.py --list
python rag/manage_index.py --rollback BUILD_ID
```

Run `python rag/ingest.py --recrawl` from an external scheduler such as cron or
the chosen deployment platform's scheduled-job facility. The cadence is set by
that scheduler; all currently discovered sources use the same crawl cadence.
See [docs/OFFLINE_MODE.md](docs/OFFLINE_MODE.md) for cloud/local model setup,
offline browser caching, and voice-input limitations.

The Ramanujan public files used by the kiosk are copied from the viewer before
`npm run dev` and `npm run build`. Edit the source of truth under
`ramanujan-viewer/public/data/`, not a generated kiosk copy.

## Tests and checks

Run the focused browser-side unit tests from `frontend/`:

```bash
npm test
```

Run Python navigation and closure tests from the repository root:

```bash
python -m unittest backend.navigation.test_weighted_dijkstra -v
python -m unittest backend.navigation.test_walkable_graph -v
python -m unittest backend.test_closures -v
```

Other data-review tools and tests are documented in `backend/navigation/README.md`
and the guides below. Generated graph checks do not replace review against the
source plan and a physical walk-through.

## Deployment

The repository has local deployment configuration for a static frontend and a
containerized API. The frontend uses the root `amplify.yml` monorepo build
spec. The root `Dockerfile` runs the API with Gunicorn, and
`requirements-deploy.txt` omits drawing-authoring dependencies. Deployment
still requires AWS account setup, the Groq secret, the FAISS index, an exact
production CORS origin, and a decision on durable closure/session storage.
See [docs/AWS_DEPLOYMENT.md](docs/AWS_DEPLOYMENT.md) for AWS setup and current
limits. The repository does not create cloud resources.

### Cloudflare single-origin deployment

Cloudflare can serve the React application and QR route pages publicly while a
Cloudflare Worker forwards `/api/*` to the existing Flask Docker image running
as a Cloudflare Container. Phones can open QR links over mobile internet
without connecting to the kiosk's local network. Indoor route calculation and
building data remain in the frontend; the container supports chat, Malayalam
TTS, directories, and closure APIs. Cloudflare Containers require a Workers
Paid plan, and the ignored FAISS index must be securely staged before deploy.

See [docs/CLOUDFLARE_DEPLOYMENT.md](docs/CLOUDFLARE_DEPLOYMENT.md) for setup,
secrets, deployment, verification, and known limitations.

## Security and data notes

- Never commit `.env` files, API keys, AWS credentials, or staff keys.
- `VITE_*` values are public frontend build values, not secrets.
- Closure reads are public; closure writes require `NAVIKA_STAFF_KEY`. This is
  a shared-key prototype, not a full staff authentication system.
- AWS container filesystems are ephemeral. Current JSON closure persistence
  and in-memory chat sessions are not reliable shared storage for multiple
  tasks or restarts.
- Review source-plan permissions before distributing originals. The repo may
  contain supplied CAD/BIM/PDF files and derived building geometry.
- The navigation graphs are prototype data. Verify route accessibility,
  stairs/lifts, bridge alignment, distances, and emergency paths in person
  before operational or safety-critical use.

## Documentation

- [docs/MGEORGE_KIOSK_NAVIGATION.md](docs/MGEORGE_KIOSK_NAVIGATION.md): M. George graph generation, review, route data and phone guidance
- [docs/RAMANUJAN_DXF_MULTIFLOOR.md](docs/RAMANUJAN_DXF_MULTIFLOOR.md): Ramanujan multi-floor geometry and route data
- [docs/AWS_DEPLOYMENT.md](docs/AWS_DEPLOYMENT.md): Amplify and ECS deployment preparation and AWS steps
- [docs/CLOUDFLARE_DEPLOYMENT.md](docs/CLOUDFLARE_DEPLOYMENT.md): single-origin Cloudflare Worker, static assets, and backend Container setup
- [docs/OFFLINE_MODE.md](docs/OFFLINE_MODE.md): cloud and local model modes, offline navigation, setup requirements, and limitations
- [docs/RAG_PIPELINE.md](docs/RAG_PIPELINE.md): source registry, scheduled crawling, chunking, embeddings, FAISS versioning, readiness, and rollback
- [docs/CODEX_HANDOFF_REPORT.md](docs/CODEX_HANDOFF_REPORT.md): CAD-to-3D methodology and source-data caveats
- [docs/PROJECT_GUIDE.md](docs/PROJECT_GUIDE.md): original Phase-I project guide
- [backend/navigation/README.md](backend/navigation/README.md): Python graph algorithms and manual review process
- [data/original_sources/README.md](data/original_sources/README.md): inventory of source files
