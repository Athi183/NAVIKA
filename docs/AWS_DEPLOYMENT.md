# NAVIKA AWS deployment

This repo is prepared for a split deployment: the React/Vite kiosk is a static
site, and the Flask API runs in a container. Floor geometry, graph data, route
calculation, QR URLs, and the 3D viewer stay in the frontend; the API serves
chat/RAG, Malayalam audio, directory and closure endpoints.

## What is prepared in the repository

- `Dockerfile` runs Flask with Gunicorn on `$PORT` and installs the API/RAG
  runtime dependencies. It excludes authoring drawings and local secrets from
  the container build context.
- `requirements-deploy.txt` avoids installing the CAD/IFC authoring pipeline
  for the web API. It still includes CPU PyTorch/Transformers for Malayalam
  TTS and sentence-transformers/FAISS for RAG, so the image and memory use are
  substantial.
- The root `amplify.yml` builds the frontend monorepo app from `frontend/`.
- `backend/app.py` limits browser CORS to `NAVIKA_CORS_ORIGINS`. Its default
  allows only local Vite development origins; set the production site URL in
  the container environment.
- Flask's direct-run mode no longer enables the debugger.

## Before deployment

1. Review the local deployment changes and publish the branch/commit that
   contains them to the GitHub repository. Amplify must be able to read that
   branch. Do not put API keys in Git or in any `VITE_*` variable.
2. Confirm the GitHub repository may be used for deployment. It includes
   original building drawings and derived floor data. Anyone with repository
   access may be able to retrieve tracked files.
3. Obtain the Groq API key. Store it in AWS Secrets Manager and pass it to the
   container as `GROQ_API_KEY` (or the name expected by the Groq client).
4. Supply `rag/vectorstore/` to the image build. It is intentionally ignored
   by Git, so the current checkout does not contain the FAISS index. Without
   it, chat/RAG retrieval will fall back to its error response. Rebuild it
   using the repository's RAG ingestion workflow or securely stage the
   reviewed index before building. Do not commit credentials or private crawl
   data with it.
5. Decide whether the closure feature is only a single-instance demo. Its
   state is stored in `backend/closures_state.json` by default. Container
   filesystems are ephemeral and replicas do not share that file. For a pilot,
   keep one task and accept that redeploying can reset closures; for reliable
   operation, change the storage implementation to a shared durable store
   before enabling staff updates. Set `NAVIKA_STAFF_KEY` in Secrets Manager;
   without it, closure updates remain disabled.
6. Chat conversation state is held in process memory. The container is
   configured for one Gunicorn worker so a single task keeps a conversation
   together. Sessions reset on restart; multiple tasks need shared session
   storage and sticky/session-aware design.

## AWS steps

### 1. Deploy the backend on Amazon ECS Express Mode

For a new deployment, use ECS Express Mode on AWS Fargate. AWS App Runner is
closed to new customers. The Express Mode service creates the ECS service,
load balancer, networking, and related resources through a guided setup.

1. In the AWS Console, choose a region close to your users and open **Amazon
   ECR**. Create a private repository named `navika-api`.
2. Build the image from the repository root. The FAISS index must be staged at
   `rag/vectorstore/` before this step if live RAG is required.
3. Push the image to ECR. Use the account ID, region, and ECR URI shown in the
   console. For a local Docker client, the command pattern is:

   ```bash
   aws ecr get-login-password --region REGION \
     | docker login --username AWS --password-stdin ACCOUNT_ID.dkr.ecr.REGION.amazonaws.com
   docker build --platform linux/amd64 -t navika-api -f Dockerfile .
   docker tag navika-api:latest ACCOUNT_ID.dkr.ecr.REGION.amazonaws.com/navika-api:latest
   docker push ACCOUNT_ID.dkr.ecr.REGION.amazonaws.com/navika-api:latest
   ```

   If the computer has no AWS CLI, use AWS CloudShell or install/configure the
   CLI locally with an IAM identity that has ECR push permissions.
4. Open **Amazon ECS → Create → Express Mode** and select the ECR image.
   Configure container port `8000`, health check path `/api/health`, and a
   small pilot service with one task. Start with at least 2 vCPU and 4 GiB
   memory, then adjust after observing model and request memory in CloudWatch.
   The image is large because of PyTorch/Transformers; allow a longer first
   startup and health-check grace period.
5. Add these container environment values:

   | Name | Value |
   |---|---|
   | `PORT` | `8000` |
   | `NAVIKA_CORS_ORIGINS` | Exact Amplify URL, e.g. `https://main.xxxxxx.amplifyapp.com` |
   | `GROQ_API_KEY` | Inject from Secrets Manager |
   | `NAVIKA_STAFF_KEY` | A long random key from Secrets Manager, if staff closure editing is enabled |
   | `TOKENIZERS_PARALLELISM` | `false` |

6. Create the service and wait until `/api/health` is healthy. Copy its HTTPS
   service URL. Review CloudWatch logs for startup errors and verify that
   `/api/chat` works only after the FAISS index and Groq secret are present.

### 2. Deploy the frontend with AWS Amplify

1. Open **AWS Amplify → Create new app → Host web app**, connect GitHub, and
   choose the branch containing the deployment changes.
2. Set the monorepo app root to `frontend`. Amplify should use the root
   `amplify.yml`; verify build output is `frontend/dist` (the build
   spec's `appRoot: frontend` makes `dist` relative to the app root).
3. Add frontend build environment variables:

   | Name | Value |
   |---|---|
   | `VITE_API_BASE_URL` | Backend HTTPS service URL, with no trailing slash |
   | `VITE_ENABLE_CHAT_DEMO_MODE` | `false` |
   | `VITE_NAVIKA_BASE_URL` | Leave unset so QR links use the deployed site origin |

4. Add an Amplify redirect/rewrite rule for a single-page app: source `</^[\\s\\S]*$/>`, target `/index.html`, status `200`. This lets direct URLs such as `/navigation` and phone route links load correctly.
5. Deploy. Open the Amplify URL, verify navigation/3D/QR, then verify chat and
   Malayalam audio. Update the backend's `NAVIKA_CORS_ORIGINS` to the exact
   final Amplify domain (including any custom domain) and redeploy the API if
   the URL changed.

## Remaining reliability and release requirements

- The route geometry and connector placement are derived from drawings and
  still need on-site validation before being used as safety-critical
  directions.
- Staff closure state and conversation sessions are not durable/shared across
  restarts or multiple tasks yet.
- This is not a production authentication system: `NAVIKA_STAFF_KEY` is a
  shared secret for the closure editor. Prefer an authenticated staff login
  before public operational use.
- Add CloudWatch alarms, domain/TLS configuration, backup strategy, and a
  review of AWS costs before a public launch. No database is required for the
  current frontend route graph; SQLite/FAISS remain local artifacts unless
  the data architecture is changed.
