FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PORT=8000

RUN apt-get update && apt-get install -y --no-install-recommends \
      espeak-ng \
      libespeak1 \
      libgomp1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements-deploy.txt ./requirements-deploy.txt
RUN pip install --upgrade pip && pip install -r requirements-deploy.txt

# Keep source paths intact: backend imports sibling interaction/ and rag/.
COPY backend ./backend
COPY interaction ./interaction
COPY rag ./rag
COPY data/navigation ./data/navigation

WORKDIR /app/backend
EXPOSE 8000
CMD ["sh", "-c", "gunicorn --bind 0.0.0.0:${PORT:-8000} --workers 1 --threads 4 --timeout 180 app:app"]
