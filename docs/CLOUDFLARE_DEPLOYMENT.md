# NAVIKA deployment on Cloudflare

This setup serves the React application and its static navigation data from
Cloudflare Workers Static Assets. Requests to `/api/*` are forwarded through a
Worker to the existing Flask Docker image running as a Cloudflare Container.
The kiosk and phones use the same public HTTPS origin, so QR links do not need
localhost, a LAN address, or the kiosk's Wi-Fi.

Indoor route calculation stays in the browser and uses the bundled graph data.
It does not call the backend for each route. Chat, Malayalam TTS, directories,
and staff closure APIs use the Flask container. This deployment is online; it
does not provide first-visit offline phone access.

## Requirements and known blockers

- Cloudflare Workers Paid plan: Containers are a paid Workers feature.
- Docker or a compatible builder for the first container deployment.
- `GROQ_API_KEY` configured as a Worker secret for live Ask NAVIKA answers.
- `rag/vectorstore/` securely staged before building the container. It is
  intentionally ignored by Git and is absent from a fresh checkout. Without
  that index, RAG cannot load. Do not commit private index data or secrets.
- The container is configured as a single 2-vCPU / 8-GiB instance because the
  current image includes PyTorch, Transformers, sentence-transformers, and
  FAISS. Confirm container sizing and account limits before production use.
- Flask session and closure state are currently in memory/local files. They
  can reset when the container sleeps, restarts, or is redeployed.

## One-time setup

1. Install Node.js/npm and ensure Docker is running.
2. From this directory, install the Cloudflare deployment dependencies:

   ```bash
   cd cloudflare
   npm install
   ```

3. Authenticate Wrangler with the Cloudflare account that owns the Workers
   Paid plan:

   ```bash
   npx wrangler login
   ```

4. Configure secrets without placing them in Git:

   ```bash
   npx wrangler secret put GROQ_API_KEY
   npx wrangler secret put NAVIKA_STAFF_KEY
   ```

   Skip the staff key if staff closure editing is not enabled. Without it,
   the existing backend keeps closure updates disabled.

5. Build or securely stage the reviewed FAISS artifact under
   `rag/vectorstore/`. Verify it matches the current embedding model and
   campus content before deploying.

## Deploy

From `cloudflare/`:

```bash
npm run deploy
```

This builds the frontend with same-origin API mode, builds the backend image
from the root `Dockerfile`, and deploys the Worker plus assets. Cloudflare
prints the public `workers.dev` URL when deployment completes. A custom domain
can be attached in the Cloudflare dashboard.

## Verify the public flow

- Open the public URL and confirm the frontend loads.
- Open `/navigation`, create a route QR, and scan it using a phone on mobile
  data. The QR should use the public Cloudflare origin.
- Open the resulting `/route` URL directly to verify SPA routing and route
  data loading.
- Check `/api/health` for the backend process. Then test `/api/chat`; the first
  request can be slow while the container and RAG model initialize.
- Check Cloudflare Worker and Container logs if requests return 503 or the
  backend reports that the knowledge index is missing.

Cloudflare deployment documents:

- [Workers Static Assets and SPA routing](https://developers.cloudflare.com/workers/static-assets/routing/single-page-application/)
- [Cloudflare Containers](https://developers.cloudflare.com/containers/)
