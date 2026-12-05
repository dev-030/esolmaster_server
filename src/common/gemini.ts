import axios from 'axios';

export type GeminiPart =
  | { text: string }
  | { inline_data: { mime_type: string; data: string } };

export type GeminiOptions = {
  /** Gemini responseSchema (OpenAPI subset). */
  schema?: Record<string, unknown>;
  /** Per-request timeout in milliseconds. Defaults to 60 seconds. */
  timeoutMs?: number;
  /** Override the model failover list. */
  models?: string[];
};

const DEFAULT_MODELS = [
  'gemini-3.6-flash',
  'gemini-3.5-flash',
  'gemini-2.5-flash',
];

const stripCodeFence = (value: string) =>
  value
    .replace(/^\s*```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/, '')
    .trim();

/**
 * Call Gemini and parse a JSON reply. Tries each model in turn so a busy or
 * retired model does not stop the caller. Throws when there is no key or every
 * model fails; the caller decides on its own fallback.
 */
export async function geminiJson<T>(
  parts: GeminiPart[],
  options: GeminiOptions = {},
): Promise<T> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('GEMINI_API_KEY is not set');

  const models =
    options.models ??
    (process.env.GEMINI_MODELS
      ? process.env.GEMINI_MODELS.split(',').map((model) => model.trim()).filter(Boolean)
      : DEFAULT_MODELS);

  let lastError: unknown;

  for (const model of models) {
    try {
      const response = await axios.post(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          contents: [{ role: 'user', parts }],
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0,
            ...(options.schema ? { responseSchema: options.schema } : {}),
          },
        },
        {
          headers: {
            'x-goog-api-key': apiKey,
            'Content-Type': 'application/json',
          },
          timeout: options.timeoutMs ?? 60000,
        },
      );

      const text = (
        response.data?.candidates?.[0]?.content?.parts ?? []
      )
        .map((part: any) => part?.text ?? '')
        .join('')
        .trim();

      if (!text) throw new Error('Gemini returned an empty reply');
      return JSON.parse(stripCodeFence(text)) as T;
    } catch (error) {
      lastError = error;
      const status = (error as any)?.response?.status;
      const message =
        (error as any)?.response?.data?.error?.message ||
        (error instanceof Error ? error.message : String(error));
      // Model names and statuses are safe to log; never log the key.
      console.warn(
        `[Gemini] ${model} failed (${status || 'network'}: ${message}). Trying the next model.`,
      );
    }
  }

  const message =
    (lastError as any)?.response?.data?.error?.message ||
    (lastError instanceof Error ? lastError.message : String(lastError));
  throw new Error(`All Gemini models failed: ${message}`);
}
