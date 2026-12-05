import axios from 'axios';
import { BadGatewayException, ServiceUnavailableException } from '@nestjs/common';

// Gemini's prebuilt voices have no fixed accent; we ask for one. Ids follow Kokoro's pattern:
// first letter g = British, u = American (Kokoro uses b / a); second letter f = woman, m = man.
const BASE_VOICES = [
  ['f', 'Achernar', 'soft'], ['f', 'Sulafat', 'warm'], ['f', 'Aoede', 'breezy'], ['f', 'Kore', 'firm'], ['f', 'Leda', 'youthful'],
  ['m', 'Algenib', 'gravelly'], ['m', 'Charon', 'informative'], ['m', 'Iapetus', 'clear'], ['m', 'Puck', 'upbeat'], ['m', 'Orus', 'firm'],
] as const;
export const GEMINI_VOICES = BASE_VOICES.flatMap(([sex, name, note]) =>
  (['g', 'u'] as const).map((accent) => ({
    id: `${accent}${sex}_${name.toLowerCase()}`,
    name,
    label: `${name} · ${accent === 'g' ? 'British' : 'American'} English · ${sex === 'f' ? 'Female' : 'Male'} · ${note}`,
  })),
);

const isAmerican = (voice: string) => voice.startsWith('u');
const accentWords = (voice: string) =>
  isAmerican(voice) ? 'a natural, standard American accent' : 'a natural, standard southern British accent (not American)';

export const isGeminiVoice = (voice: string) => GEMINI_VOICES.some(({ id }) => id === voice);

// 3.1 preview takes a style note (British accent, pace); 3.8 Flash-Lite is the stable fallback.
const DEFAULT_MODELS = ['gemini-3.1-flash-tts-preview', 'gemini-3.8-flash-lite-tts'];

export type SpeechTurn = { voice: string; text: string };

const pace = (speed: number) =>
  speed < 0.95 ? 'a little slowly and clearly' : speed > 1.05 ? 'at a lively, natural pace' : 'clearly, at a natural pace';

/** The request body for one model. A dialogue (exactly two voices) is spoken in one go; more voices are split by the caller. */
export const speechRequest = (model: string, turns: SpeechTurn[], speed: number) => {
  const voices = [...new Set(turns.map((turn) => turn.voice))];
  const dialogue = voices.length === 2;
  const speaker = (voice: string) => `Speaker${voices.indexOf(voice) + 1}`;
  const voiceConfig = (voice: string) => ({
    prebuiltVoiceConfig: { voiceName: GEMINI_VOICES.find(({ id }) => id === voice)!.name },
  });
  const speechConfig = dialogue
    ? { multiSpeakerVoiceConfig: { speakerVoiceConfigs: voices.map((voice) => ({ speaker: speaker(voice), voiceConfig: voiceConfig(voice) })) } }
    : { voiceConfig: voiceConfig(voices[0]) };

  // 3.8 models refuse style notes and want each dialogue line tagged with its speaker; the accent is set by language code.
  const languageCode = isAmerican(voices[0]) ? 'en-US' : 'en-GB';
  if (model.startsWith('gemini-3.8')) {
    return {
      contents: [{
        parts: dialogue
          ? turns.map((turn) => ({ text: turn.text, speechMetadata: { speaker: speaker(turn.voice) } }))
          : [{ text: turns.map((turn) => turn.text).join('\n') }],
      }],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { languageCode, ...speechConfig } },
    };
  }
  const script = turns.map((turn) => (dialogue ? `${speaker(turn.voice)}: ${turn.text}` : turn.text)).join('\n');
  const note =
    `Read this aloud for an English listening exam for adult learners in the UK. ` +
    (dialogue && isAmerican(voices[0]) !== isAmerican(voices[1])
      ? `Speaker1 uses ${accentWords(voices[0])}; Speaker2 uses ${accentWords(voices[1])}. `
      : `Use ${accentWords(voices[0])}. `) +
    `Speak ${pace(speed)}, warm and natural${dialogue ? ', with real pauses between the speakers' : ''}. Say every word exactly as written.`;
  return {
    contents: [{ parts: [{ text: `${note}\n\n${script}` }] }],
    generationConfig: { responseModalities: ['AUDIO'], speechConfig },
  };
};

/** Gemini returns raw 16-bit mono PCM; wrap it as WAV so it joins and uploads like Kokoro's audio. */
const pcmToWav = (pcm: Buffer, rate: number) => {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
};

/** Speaks one voice, or a two-voice dialogue, with Gemini. Tries each model in turn. */
export async function geminiSpeech(turns: SpeechTurn[], speed: number): Promise<Buffer> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new ServiceUnavailableException('Gemini voices are not configured');
  const models = process.env.GEMINI_TTS_MODELS
    ? process.env.GEMINI_TTS_MODELS.split(',').map((model) => model.trim()).filter(Boolean)
    : DEFAULT_MODELS;

  let lastMessage = '';
  for (const model of models) {
    try {
      const response = await axios.post(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        speechRequest(model, turns, speed),
        { headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' }, timeout: 180_000 },
      );
      const audio = (response.data?.candidates?.[0]?.content?.parts ?? []).find((part: any) => part?.inlineData?.data)?.inlineData;
      if (!audio) throw new Error('no audio in the reply');
      const rate = Number(/rate=(\d+)/.exec(audio.mimeType ?? '')?.[1] ?? 24000);
      return pcmToWav(Buffer.from(audio.data, 'base64'), rate);
    } catch (error) {
      lastMessage = (error as any)?.response?.data?.error?.message || (error instanceof Error ? error.message : String(error));
      // Model names and messages are safe to log; never the key.
      console.warn(`[Gemini TTS] ${model} failed: ${lastMessage}. Trying the next model.`);
    }
  }
  throw new BadGatewayException(`Gemini could not make the audio: ${lastMessage}`);
}
