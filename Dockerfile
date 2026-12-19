FROM python:3.12-slim

# Instalar FFmpeg/FFprobe oficial para validacion real de codecs en la nube
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY backend/requirements.txt ./backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt

COPY backend ./backend
COPY data/autonomous_catalog.json ./data/autonomous_catalog.json

# Variables recomendadas (definir ADMIN_PASSWORD y TMDB_API_KEY en el panel del proveedor cloud; nunca en el repo)
ENV PORT=8000
EXPOSE 8000

CMD ["sh", "-c", "uvicorn backend.resolver_server:app --host 0.0.0.0 --port ${PORT:-8000}"]
