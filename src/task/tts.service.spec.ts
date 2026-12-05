import { BadRequestException } from '@nestjs/common';
import { joinWavs, TtsService } from './tts.service';

describe('TtsService', () => {
  const asset = {
    audioUrl: 'https://media.example.test/audio.wav',
    voice: 'bf_emma',
    modelRevision: 'f3ff3571791e39611d31c381e3a41a3af07b4987-sp1.00-h2',
  };
  let prisma: any;
  let uploadService: any;
  let service: TtsService;

  beforeEach(() => {
    prisma = { ttsAudioAsset: { findUnique: jest.fn(), upsert: jest.fn() } };
    uploadService = { uploadGeneratedAudio: jest.fn() };
    service = new TtsService(prisma, uploadService);
  });

  it('rejects blank, oversized, and unsupported-voice requests before lookup', async () => {
    await expect(service.generate('  ', 'bf_emma')).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.generate('hello', 'not-a-voice')).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.generate('x'.repeat(5001), 'bf_emma')).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.ttsAudioAsset.findUnique).not.toHaveBeenCalled();
  });

  it('returns the stored audio without invoking the generator on a cache hit', async () => {
    prisma.ttsAudioAsset.findUnique.mockResolvedValue(asset);

    await expect(service.generate('  Hello   learner. ', 'bf_emma')).resolves.toEqual({
      ...asset,
      cacheHit: true,
    });
    expect(prisma.ttsAudioAsset.findUnique).toHaveBeenCalledWith({
      where: {
        textHash_voice_language_modelRevision: expect.objectContaining({
          voice: 'bf_emma',
          language: 'en-gb',
          modelRevision: 'f3ff3571791e39611d31c381e3a41a3af07b4987-sp1.00-h2',
        }),
      },
      select: { audioUrl: true, voice: true, modelRevision: true },
    });
  });

  it('uploads and persists a valid generated WAV on a cache miss', async () => {
    prisma.ttsAudioAsset.findUnique.mockResolvedValue(null);
    prisma.ttsAudioAsset.upsert.mockResolvedValue(asset);
    uploadService.uploadGeneratedAudio.mockResolvedValue({
      secureUrl: asset.audioUrl,
      publicId: 'generated_speech/test',
    });
    const originalFetch = global.fetch;
    const wav = Buffer.alloc(48);
    wav.write('RIFF', 0, 'ascii');
    global.fetch = jest.fn().mockResolvedValue(
      new Response(wav, { status: 200, headers: { 'content-type': 'audio/wav' } }),
    ) as any;
    process.env.KOKORO_TTS_URL = 'http://kokoro:8000/';
    process.env.KOKORO_TTS_TOKEN = 'test-secret';

    try {
      await expect(service.generate('Hello learner.', 'bf_emma')).resolves.toEqual({
        ...asset,
        cacheHit: false,
      });
      expect(uploadService.uploadGeneratedAudio).toHaveBeenCalledWith(wav, expect.stringContaining('bf_emma'));
      expect(prisma.ttsAudioAsset.upsert).toHaveBeenCalled();
    } finally {
      global.fetch = originalFetch;
      delete process.env.KOKORO_TTS_URL;
      delete process.env.KOKORO_TTS_TOKEN;
    }
  });

  it('joins same-format WAV clips with silence between them', () => {
    const wav = (samples: number[]) => {
      const data = Buffer.alloc(samples.length * 2);
      samples.forEach((sample, index) => data.writeInt16LE(sample, index * 2));
      const header = Buffer.alloc(44);
      header.write('RIFF', 0, 'ascii');
      header.writeUInt32LE(36 + data.length, 4);
      header.write('WAVEfmt ', 8, 'ascii');
      header.writeUInt32LE(16, 16);
      header.writeUInt16LE(1, 20); // PCM
      header.writeUInt16LE(1, 22); // mono
      header.writeUInt32LE(10, 24); // 10 samples a second keeps the gap small
      header.writeUInt32LE(20, 28);
      header.writeUInt16LE(2, 32);
      header.writeUInt16LE(16, 34);
      header.write('data', 36, 'ascii');
      header.writeUInt32LE(data.length, 40);
      return Buffer.concat([header, data]);
    };
    const joined = joinWavs([wav([1, 2]), wav([3])], 0.2);
    expect(joined.readUInt32LE(40)).toBe(10); // 2 + 2 silent + 1 samples
    expect([0, 1, 2, 3, 4].map((index) => joined.readInt16LE(44 + index * 2))).toEqual([1, 2, 0, 0, 3]);
    expect(joined.readUInt32LE(4)).toBe(36 + 10);
  });

  it('rejects a dialogue with an unknown voice or no lines before generating', async () => {
    await expect(service.generateDialogue([])).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.generateDialogue([{ text: 'Hi', voice: 'nope' }])).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.ttsAudioAsset.findUnique).not.toHaveBeenCalled();
  });
});

describe('turnGap', () => {
  it('stays between 0.35 and 0.8 seconds and grows with longer lines', () => {
    const { turnGap } = require('./tts.service');
    const short = turnGap('Yes, please.', 0);
    const long = turnGap('I would like to book a table for four people on Saturday evening at about eight.', 0);
    expect(short).toBeGreaterThanOrEqual(0.35);
    expect(long).toBeLessThanOrEqual(0.8);
    expect(long).toBeGreaterThan(short);
  });
});
