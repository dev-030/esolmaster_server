import axios from 'axios';
import { geminiJson } from './gemini';

jest.mock('axios');

const post = axios.post as jest.Mock;

const reply = (text: string) => ({
  data: { candidates: [{ content: { parts: [{ text }] } }] },
});

describe('geminiJson', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.GEMINI_API_KEY = 'test-key';
    process.env.GEMINI_MODELS = 'model-a,model-b';
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_MODELS;
    jest.restoreAllMocks();
  });

  it('fails over to the next model and parses fenced JSON', async () => {
    post
      .mockRejectedValueOnce(new Error('model busy'))
      .mockResolvedValueOnce(reply('```json\n{"ok":true}\n```'));

    await expect(geminiJson([{ text: 'mark this' }])).resolves.toEqual({ ok: true });

    expect(post).toHaveBeenCalledTimes(2);
    expect(String(post.mock.calls[0][0])).toContain('model-a');
    expect(String(post.mock.calls[1][0])).toContain('model-b');
    expect(post.mock.calls[0][1].generationConfig).toMatchObject({
      responseMimeType: 'application/json',
      temperature: 0,
    });
    expect(post.mock.calls[0][2].headers['x-goog-api-key']).toBe('test-key');
  });

  it('sends inline data parts unchanged', async () => {
    post.mockResolvedValueOnce(reply('{"transcript":"hello"}'));

    await geminiJson([
      { inline_data: { mime_type: 'audio/webm', data: 'AAAA' } },
      { text: 'transcribe' },
    ]);

    expect(post.mock.calls[0][1].contents[0].parts[0]).toEqual({
      inline_data: { mime_type: 'audio/webm', data: 'AAAA' },
    });
  });

  it('passes a response schema when given', async () => {
    post.mockResolvedValueOnce(reply('{"ok":true}'));
    const schema = { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } } };

    await geminiJson([{ text: 'x' }], { schema });

    expect(post.mock.calls[0][1].generationConfig.responseSchema).toEqual(schema);
  });

  it('throws when no key is set', async () => {
    delete process.env.GEMINI_API_KEY;

    await expect(geminiJson([{ text: 'x' }])).rejects.toThrow('GEMINI_API_KEY');
    expect(post).not.toHaveBeenCalled();
  });

  it('throws when every model fails', async () => {
    post.mockRejectedValue(new Error('down'));

    await expect(geminiJson([{ text: 'x' }])).rejects.toThrow('All Gemini models failed');
    expect(post).toHaveBeenCalledTimes(2);
  });
});
