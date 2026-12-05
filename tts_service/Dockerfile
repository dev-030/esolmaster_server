FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DEFAULT_TIMEOUT=180 \
    PIP_RETRIES=10 \
    HF_HOME=/models/huggingface \
    KOKORO_MODEL_REVISION=f3ff3571791e39611d31c381e3a41a3af07b4987

RUN apt-get update && apt-get install -y --no-install-recommends espeak-ng libsndfile1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY tts_service/requirements.txt /tmp/requirements.txt

# Keep PyTorch CPU-only so the inference image does not pull GPU runtimes.
RUN pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu torch==2.6.0
RUN pip install --no-cache-dir -r /tmp/requirements.txt
# Misaki needs the English spaCy model at import time. Installing it during
# startup leaves spaCy's model discovery stale in that process.
RUN python -m spacy download en_core_web_sm

COPY tts_service/app.py /app/app.py

RUN useradd --system --uid 10001 --create-home appuser \
    && mkdir -p /models/huggingface \
    && chown -R appuser:appuser /app /models
USER appuser

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=600s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health/ready', timeout=3)"
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
