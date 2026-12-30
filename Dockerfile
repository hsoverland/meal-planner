FROM python:3.13-alpine
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 DATA_DIR=/data
RUN pip install --no-cache-dir --only-binary=:all: cryptography==51.0.1
COPY app /app
EXPOSE 8000
HEALTHCHECK --interval=60s --timeout=5s --start-period=10s CMD wget -q -O /dev/null http://127.0.0.1:8000/healthz
# Starts as root only to give the data folder to PUID:PGID (568 by default), then runs as that user.
CMD ["python", "/app/server.py"]
