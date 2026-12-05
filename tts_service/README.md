# Kokoro speech service

This private CPU service generates British-English WAV audio for teacher-authored activity scripts and prompts. Learners play the stored audio; they never run model inference.

## Dokploy deployment

Create a separate service from the backend repository with build context `/` and Dockerfile `tts_service/Dockerfile`. Do not publish port 8000 to the internet. Attach the service to the same private Dokploy network as the NestJS API, then configure the backend service with:

- `KOKORO_TTS_URL=http://<private-tts-service-name>:8000`
- `KOKORO_TTS_TOKEN=<long-random-secret>`
- `KOKORO_MODEL_REVISION=f3ff3571791e39611d31c381e3a41a3af07b4987`

Set the same secret as `TTS_SERVICE_TOKEN` on the TTS service. Treat it like an API credential; never commit it or put it in frontend environment variables. Route `/health/live` and `/health/ready` for container health checks. Persist `/models/huggingface` in a volume to avoid re-downloading model files after container replacement.

The first startup downloads the model and British voice packs from Hugging Face, so the service must have outbound network access during initial boot. Inference is CPU-only and serialized in one process to protect the 16 GB VPS from concurrent model allocations. This service is for generation during authoring, not for handling learner playback traffic.

## Local smoke test

Build from the backend repository root:

```sh
docker build -t esolmaster-kokoro-tts:dev -f tts_service/Dockerfile .
docker run --rm -p 127.0.0.1:8000:8000 \
  -e TTS_SERVICE_TOKEN=local-test-token \
  -v kokoro-model-cache:/models/huggingface \
  esolmaster-kokoro-tts:dev
```

Check `http://127.0.0.1:8000/health/ready`. The `/synthesize` endpoint expects JSON `{ "text": "...", "voice": "bf_emma" }` and header `X-TTS-Service-Token: local-test-token`.
