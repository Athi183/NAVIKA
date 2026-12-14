FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PORT=8000

RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get update && apt-get install -y --no-install-recommends \
      espeak-ng \
      libespeak1 \
      libgomp1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements-deploy.txt ./requirements-deploy.txt
COPY backend/requirements.txt ./backend/requirements.txt
COPY rag/requirements.txt ./rag/requirements.txt
RUN pip install --upgrade pip \
    && pip install --extra-index-url https://download.pytorch.org/whl/cpu -r requirements-deploy.txt

# Keep source paths intact: backend imports sibling interaction/ and rag/.
COPY backend ./backend
COPY interaction ./interaction
COPY rag ./rag
COPY data/navigation ./data/navigation

WORKDIR /app/backend
EXPOSE 8000
CMD ["sh", "-c", "gunicorn --bind 0.0.0.0:${PORT:-8000} --workers 1 --threads 4 --timeout 180 app:app"]
