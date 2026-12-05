import { BadGatewayException, BadRequestException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFile, unlink } from 'node:fs/promises';
import { PrismaService } from 'src/database/prisma.service';
import { UploadService } from 'src/upload/upload.service';
import { speakable } from './speakable';
import { GEMINI_VOICES, geminiSpeech, isGeminiVoice } from './gemini-tts';

const execFileAsync = promisify(execFile);

// Kokoro's own grades, as words: A best; B-/C+ good; C okay; D basic. b = British, a = American.
export const KOKORO_VOICES = [
  { id: 'bf_emma', label: 'Emma · British English · Female · good' },
  { id: 'bf_isabella', label: 'Isabella · British English · Female · okay' },
  { id: 'bf_alice', label: 'Alice · British English · Female · basic' },
  { id: 'bf_lily', label: 'Lily · British English · Female · basic' },
  { id: 'bm_george', label: 'George · British English · Male · okay' },
  { id: 'bm_fable', label: 'Fable · British English · Male · okay' },
  { id: 'bm_lewis', label: 'Lewis · British English · Male · basic' },
  { id: 'bm_daniel', label: 'Daniel · British English · Male · basic' },
  { id: 'af_heart', label: 'Heart · American English · Female · best' },
  { id: 'af_bella', label: 'Bella · American English · Female · best' },
  { id: 'af_nicole', label: 'Nicole · American English · Female · good' },
  { id: 'af_sarah', label: 'Sarah · American English · Female · good' },
  { id: 'af_aoede', label: 'Aoede · American English · Female · good' },
  { id: 'af_kore', label: 'Kore · American English · Female · good' },
  { id: 'af_nova', label: 'Nova · American English · Female · okay' },
  { id: 'af_alloy', label: 'Alloy · American English · Female · okay' },
  { id: 'am_michael', label: 'Michael · American English · Male · good' },
  { id: 'am_fenrir', label: 'Fenrir · American English · Male · good' },
  { id: 'am_puck', label: 'Puck · American English · Male · good' },
  { id: 'am_echo', label: 'Echo · American English · Male · basic' },
  { id: 'am_eric', label: 'Eric · American English · Male · basic' },
  { id: 'am_liam', label: 'Liam · American English · Male · basic' },
  { id: 'am_onyx', label: 'Onyx · American English · Male · basic' },
] as const;

const VOICE_IDS = new Set<string>([...KOKORO_VOICES, ...GEMINI_VOICES].map(({ id }) => id));
const MAX_TEXT_CHARS = 5000;
const MAX_DIALOGUE_LINES = 40;

const tidy = (text: string) =>
  text.replace(/[^\S\n]+/g, ' ').replace(/ *\n[\s]*/g, '\n').trim();

const readWav = (buffer: Buffer) => {
  let format: Buffer | null = null;
  let data: Buffer | null = null;
  for (let offset = 12; offset + 8 <= buffer.length; ) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = Math.min(buffer.readUInt32LE(offset + 4), buffer.length - offset - 8);
    const body = buffer.subarray(offset + 8, offset + 8 + size);
    if (id === 'fmt ') format = body;
    if (id === 'data') data = body;
    offset += 8 + size + (size % 2);
  }
  if (!format || !data) throw new BadGatewayException('Speech audio is missing its format or data');
  return { format, data };
};

/** Joins PCM WAV clips of the same format, with `gapSeconds` of silence (or one per gap) between them. */
export const joinWavs = (clips: Buffer[], gapSeconds: number | number[]): Buffer => {
  const parsed = clips.map(readWav);
  const format = parsed[0].format;
  if (parsed.some((clip) => !clip.format.subarray(0, 16).equals(format.subarray(0, 16)))) {
    throw new BadGatewayException('Dialogue lines came back in different audio formats; try again');
  }
  const byteRate = format.readUInt32LE(8);
  const blockAlign = format.readUInt16LE(12);
  const gap = (index: number) => {
    const seconds = Array.isArray(gapSeconds) ? gapSeconds[index - 1] ?? 0.45 : gapSeconds;
    return Buffer.alloc(Math.round((byteRate * seconds) / blockAlign) * blockAlign);
  };
  const data = Buffer.concat(parsed.flatMap((clip, index) => (index ? [gap(index), clip.data] : [clip.data])));
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8, 'ascii');
  header.writeUInt32LE(16, 16);
  format.copy(header, 20, 0, 16);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
};

/** Seconds of silence after a dialogue line: 0.35–0.8 s, longer after longer lines, with a little variation. */
export const turnGap = (text: string, index: number) => {
  const words = text.split(/\s+/).length;
  const wobble = [0, 0.08, -0.05, 0.12, 0.03][index % 5];
  return Math.min(0.8, Math.max(0.35, 0.35 + words * 0.02 + wobble));
};

@Injectable()
export class TtsService {
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly logger = new Logger(TtsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly uploadService: UploadService,
  ) {}

  async generate(
    textInput: string,
    voice: string,
    force = false,
    speedInput = 1,
    style = 'normal',
    draft = false,
  ) {
    if (typeof textInput !== 'string' || typeof voice !== 'string') {
      throw new BadRequestException('Text and voice are required');
    }
    // Keep line breaks: Kokoro pauses between lines.
    const text = speakable(tidy(textInput));
    if (!text || text.length > MAX_TEXT_CHARS) {
      throw new BadRequestException(`Text must be between 1 and ${MAX_TEXT_CHARS} characters`);
    }
    if (!VOICE_IDS.has(voice)) {
      throw new BadRequestException('Choose a supported British English voice');
    }

    const { speed, modelRevision } = this.speedAndRevision(speedInput, style, [voice]);
    const language = 'en-gb';
    const textHash = createHash('sha256').update(text).digest('hex');
    const key = `${textHash}:${voice}:${modelRevision}`;
    // A draft is returned as WAV bytes only; it is uploaded when the test is saved.
    if (draft) return this.synthesize(text, voice, speed);

    if (!force) {
      const cached = await this.prisma.ttsAudioAsset.findUnique({
        where: { textHash_voice_language_modelRevision: { textHash, voice, language, modelRevision } },
        select: { audioUrl: true, voice: true, modelRevision: true },
      });
      if (cached) return { ...cached, cacheHit: true };

      const pending = this.inFlight.get(key);
      if (pending) return pending;

      const generation = this.generateAndStore(
        text,
        textHash,
        voice,
        language,
        modelRevision,
        speed,
      );
      this.inFlight.set(key, generation);
      try {
        return await generation;
      } finally {
        this.inFlight.delete(key);
      }
    }

    return this.generateAndStore(
      text,
      textHash,
      voice,
      language,
      modelRevision,
      speed,
    );
  }

  private async synthesizeWithKokoro(
    text: string,
    voice: string,
    speed: number,
  ): Promise<Buffer> {
    const endpoint = process.env.KOKORO_TTS_URL;
    const token = process.env.KOKORO_TTS_TOKEN;
    if (!endpoint || !token) {
      throw new ServiceUnavailableException('Speech generation is not configured');
    }

    let response: globalThis.Response;
    try {
      response = await fetch(`${endpoint.replace(/\/$/, '')}/synthesize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-tts-service-token': token },
        body: JSON.stringify({ text, voice, speed }),
        signal: AbortSignal.timeout(180_000),
      });
    } catch {
      throw new ServiceUnavailableException('Speech generation service is unavailable');
    }
    if (!response.ok) {
      throw new BadGatewayException('Speech generation service rejected the request');
    }
    return Buffer.from(await response.arrayBuffer());
  }

  private async synthesizeWithMacSay(
    text: string,
    voice: string,
    speed: number,
  ): Promise<Buffer> {
    const female = voice[1] === 'f';
    const preferred = process.env.TTS_SAY_VOICE || (female ? 'Shelley' : 'Daniel');
    const rate = String(Math.min(400, Math.max(90, Math.round(180 * speed))));
    const file = join(
      tmpdir(),
      `esol-tts-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.wav`,
    );
    try {
      try {
        await execFileAsync(
          'say',
          ['-v', preferred, '-r', rate, '-o', file, '--data-format=LEI16@22050', text],
          { timeout: 120_000 },
        );
      } catch {
        // The preferred voice may not be installed; use the system default.
        await execFileAsync(
          'say',
          ['-r', rate, '-o', file, '--data-format=LEI16@22050', text],
          { timeout: 120_000 },
        );
      }
      const buffer = await readFile(file);
      if (buffer.length < 44 || buffer.subarray(0, 4).toString('ascii') !== 'RIFF') {
        throw new ServiceUnavailableException('Local speech generation returned invalid audio');
      }
      return buffer;
    } finally {
      await unlink(file).catch(() => undefined);
    }
  }

  private async generateAndStore(
    text: string,
    textHash: string,
    voice: string,
    language: string,
    modelRevision: string,
    speed: number,
  ) {
    const audio = await this.synthesize(text, voice, speed);
    return this.store(audio, textHash, voice, language, modelRevision);
  }

  private async synthesize(text: string, voice: string, speed: number) {
    if (isGeminiVoice(voice)) return geminiSpeech([{ voice, text }], speed);
    let audio: Buffer;
    try {
      audio = await this.synthesizeWithKokoro(text, voice, speed);
    } catch (error) {
      if (process.platform !== 'darwin') throw error;
      this.logger.warn(
        `Kokoro unavailable (${error instanceof Error ? error.message : String(error)}); using local macOS voice.`,
      );
      audio = await this.synthesizeWithMacSay(text, voice, speed);
    }
    if (audio.length < 44 || audio.subarray(0, 4).toString('ascii') !== 'RIFF') {
      throw new BadGatewayException('Speech generation service returned invalid audio');
    }
    return audio;
  }

  private async store(audio: Buffer, textHash: string, voice: string, language: string, modelRevision: string) {
    const publicId = `${textHash}-${voice}-${modelRevision.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
    const uploaded = await this.uploadService.uploadGeneratedAudio(audio, publicId);
    const asset = await this.prisma.ttsAudioAsset.upsert({
      where: {
        textHash_voice_language_modelRevision: {
          textHash,
          voice,
          language,
          modelRevision,
        },
      },
      update: {
        cloudinaryPublicId: uploaded.publicId,
        audioUrl: uploaded.secureUrl,
      },
      create: {
        textHash,
        voice,
        language,
        modelRevision,
        cloudinaryPublicId: uploaded.publicId,
        audioUrl: uploaded.secureUrl,
      },
      select: { audioUrl: true, voice: true, modelRevision: true },
    });
    return { ...asset, cacheHit: false };
  }

  /** A conversation: each line in its own voice, joined into one recording with short pauses. */
  async generateDialogue(linesInput: unknown, force = false, speedInput = 1, style = 'normal', draft = false) {
    if (!Array.isArray(linesInput) || !linesInput.length || linesInput.length > MAX_DIALOGUE_LINES) {
      throw new BadRequestException(`A dialogue needs between 1 and ${MAX_DIALOGUE_LINES} lines`);
    }
    const lines = linesInput.map((line: any) => ({
      voice: String(line?.voice ?? ''),
      text: speakable(tidy(String(line?.text ?? ''))),
    }));
    if (lines.some((line) => !line.text || !VOICE_IDS.has(line.voice))) {
      throw new BadRequestException('Every line needs text and a supported British English voice');
    }
    if (lines.reduce((total, line) => total + line.text.length, 0) > MAX_TEXT_CHARS) {
      throw new BadRequestException(`A dialogue must be under ${MAX_TEXT_CHARS} characters`);
    }

    const { speed, modelRevision } = this.speedAndRevision(speedInput, style, lines.map((line) => line.voice));
    const language = 'en-gb';
    const voice = 'dialogue';
    const textHash = createHash('sha256')
      .update(lines.map((line) => `${line.voice}|${line.text}`).join('\n'))
      .digest('hex');

    if (!force && !draft) {
      const cached = await this.prisma.ttsAudioAsset.findUnique({
        where: { textHash_voice_language_modelRevision: { textHash, voice, language, modelRevision } },
        select: { audioUrl: true, voice: true, modelRevision: true },
      });
      if (cached) return { ...cached, cacheHit: true };
    }

    const voices = new Set(lines.map((line) => line.voice));
    let audio: Buffer;
    if (voices.size === 2 && lines.every((line) => isGeminiVoice(line.voice))) {
      // Gemini speaks a two-person conversation in one go, which sounds more natural than joined lines.
      audio = await geminiSpeech(lines, speed);
    } else {
      const clips: Buffer[] = [];
      // One at a time: the Kokoro box is small and lines are short.
      for (const line of lines) clips.push(await this.synthesize(line.text, line.voice, speed));
      // Like a real conversation: quick replies to short lines, a longer beat before a reply to a long one.
      audio = joinWavs(clips, lines.slice(0, -1).map((line, index) => turnGap(line.text, index)));
    }
    if (draft) return audio;
    return this.store(audio, textHash, voice, language, modelRevision);
  }

  private speedAndRevision(speedInput: unknown, style: string, voices: string[]) {
    const styleFactor = style === 'calm' ? 0.92 : style === 'lively' ? 1.08 : 1;
    const requestedSpeed = Number.isFinite(Number(speedInput)) ? Number(speedInput) : 1;
    const speed = Math.min(1.3, Math.max(0.7, requestedSpeed * styleFactor));
    const baseRevision = process.env.KOKORO_MODEL_REVISION || 'f3ff3571791e39611d31c381e3a41a3af07b4987';
    // `-h2`: sentence pauses + spoken times/dates; older cached audio is not reused.
    if (voices.some(isGeminiVoice)) return { speed, modelRevision: `gemini-sp${speed.toFixed(2)}` };
    return { speed, modelRevision: `${baseRevision}-sp${speed.toFixed(2)}-h2` };
  }
}
