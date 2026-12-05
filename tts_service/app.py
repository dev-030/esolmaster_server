import asyncio
import hmac
import io
import os
import re
from contextlib import asynccontextmanager

import soundfile as sf
from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import Response
from huggingface_hub import hf_hub_download
from kokoro import KPipeline
from kokoro.model import KModel
from pydantic import BaseModel, Field

MODEL_REPO = "hexgrad/Kokoro-82M"
MODEL_REVISION = os.getenv(
    "KOKORO_MODEL_REVISION", "f3ff3571791e39611d31c381e3a41a3af07b4987"
)
# First letter = accent: b = British, a = American (each has its own pronunciation rules).
VOICES = {
    "bf_alice", "bf_emma", "bf_isabella", "bf_lily",
    "bm_daniel", "bm_fable", "bm_george", "bm_lewis",
    "af_heart", "af_bella", "af_nicole", "af_sarah", "af_aoede", "af_kore", "af_nova", "af_alloy",
    "am_michael", "am_fenrir", "am_puck", "am_echo", "am_eric", "am_liam", "am_onyx",
}
SERVICE_TOKEN = os.getenv("TTS_SERVICE_TOKEN", "")
MAX_TEXT_CHARS = 5000
pipelines: dict[str, KPipeline] = {}
generation_lock = asyncio.Lock()


class SynthesisRequest(BaseModel):
    text: str = Field(min_length=1, max_length=MAX_TEXT_CHARS)
    voice: str
    speed: float = Field(default=1.0, ge=0.7, le=1.3)


@asynccontextmanager
async def lifespan(_: FastAPI):
    global pipelines
    if not SERVICE_TOKEN:
        raise RuntimeError("TTS_SERVICE_TOKEN must be configured")
    config_path = hf_hub_download(
        repo_id=MODEL_REPO, filename="config.json", revision=MODEL_REVISION
    )
    model_path = hf_hub_download(
        repo_id=MODEL_REPO, filename="kokoro-v1_0.pth", revision=MODEL_REVISION
    )
    model = KModel(repo_id=MODEL_REPO, config=config_path, model=model_path)
    model = model.to("cpu").eval()
    # Both accents share one loaded model.
    pipelines = {code: KPipeline(lang_code=code, repo_id=MODEL_REPO, model=model) for code in ("b", "a")}
    for voice in VOICES:
        voice_path = hf_hub_download(
            repo_id=MODEL_REPO,
            filename=f"voices/{voice}.pt",
            revision=MODEL_REVISION,
        )
        pipelines[voice[0]].voices[voice] = pipelines[voice[0]].load_voice(voice_path)
    yield
    pipelines = {}


app = FastAPI(title="Kokoro TTS", version="1.0.0", lifespan=lifespan)


@app.get("/health/live")
async def liveness():
    return {"status": "ok"}


@app.get("/health/ready")
async def readiness():
    if not pipelines:
        raise HTTPException(status_code=503, detail="Kokoro model is not loaded")
    return {"status": "ready", "model": MODEL_REVISION}


@app.post("/synthesize")
async def synthesize(
    request: SynthesisRequest,
    x_tts_service_token: str = Header(default=""),
):
    if not SERVICE_TOKEN or not hmac.compare_digest(x_tts_service_token, SERVICE_TOKEN):
        raise HTTPException(status_code=401, detail="Unauthorized")
    if request.voice not in VOICES:
        raise HTTPException(status_code=422, detail="Unsupported voice")
    if not pipelines:
        raise HTTPException(status_code=503, detail="Kokoro model is not loaded")

    # Keep line breaks (they become longer pauses); tidy other spacing.
    text = "\n".join(" ".join(line.split()) for line in request.text.splitlines() if line.strip())
    if not text:
        raise HTTPException(status_code=422, detail="Text must contain readable content")

    try:
        async with generation_lock:
            audio_chunks = await asyncio.to_thread(
                _generate_audio, text, request.voice, request.speed
            )
    except Exception as error:
        raise HTTPException(status_code=500, detail="Kokoro synthesis failed") from error

    wav_buffer = io.BytesIO()
    sf.write(wav_buffer, audio_chunks, SAMPLE_RATE, format="WAV", subtype="PCM_16")
    return Response(
        content=wav_buffer.getvalue(),
        media_type="audio/wav",
        headers={"X-TTS-Model": MODEL_REVISION, "Cache-Control": "no-store"},
    )


SAMPLE_RATE = 24000
SENTENCE_PAUSE = 0.3  # seconds between sentences, like a breath
LINE_PAUSE = 0.6  # seconds between lines or paragraphs
SENTENCE_END = re.compile(r"(?<=[.!?])[\"')]?\s+(?=[\"'(]?[A-Z0-9£])")


def _generate_audio(text: str, voice: str, speed: float = 1.0):
    import numpy as np

    pipeline = pipelines[voice[0]]
    pieces = []
    for line_index, line in enumerate(text.split("\n")):
        for sentence_index, sentence in enumerate(SENTENCE_END.split(line)):
            if not sentence.strip():
                continue
            if pieces:
                pause = SENTENCE_PAUSE if sentence_index else LINE_PAUSE
                pieces.append(np.zeros(int(SAMPLE_RATE * pause / speed), dtype=np.float32))
            pieces.extend(
                audio.detach().cpu().numpy()
                for _, _, audio in pipeline(sentence, voice=voice, speed=speed, split_pattern=None)
            )
    if not pieces:
        raise RuntimeError("Kokoro returned no audio")
    return np.concatenate(pieces)
