import { MockGradingService } from './mock-grading.service';
import { geminiJson } from 'src/common/gemini';

jest.mock('src/common/gemini', () => ({ geminiJson: jest.fn() }));

const mockedGemini = geminiJson as jest.Mock;

describe('MockGradingService.gradeParagraph', () => {
  const service = new MockGradingService();

  beforeEach(() => jest.clearAllMocks());

  it('keeps only visible, allowed mistakes within the paragraph limit', async () => {
    mockedGemini.mockResolvedValue({
      criteria: [
        { code: 'E3.WC', met: true, evidence: 'and then' },
        { code: 'E3.WG', met: false, evidence: 'I recieve' },
      ],
      mistakes: [
        { text: 'recieve', code: 'Sp', hint: 'h', correction: 'receive' },
        { text: 'not in the text', code: 'Sp', hint: 'h', correction: 'x' },
        { text: 'letter', code: 'R', hint: 'h', correction: 'x' },
      ],
      tip: 'Use a linking word in the next paragraph.',
      safeguarding: false,
    });

    const result = await service.gradeParagraph({
      level: 'ENTRY3',
      prompt: 'Write two paragraphs.',
      paragraph: 'I recieve the letter. It is good.',
      previousParagraphs: [],
    });

    expect(result.mistakes).toEqual([
      { text: 'recieve', code: 'Sp', hint: 'h', correction: 'receive' },
    ]);
    expect(result.tip).toBe('Use a linking word in the next paragraph.');
    // Paragraph criteria only; whole-task criteria are left for the final check.
    expect(result.criteria.map((criterion) => criterion.code)).toEqual([
      'E3.WO',
      'E3.WC',
      'E3.WF',
      'E3.WG',
      'E3.WV',
      'E3.WSp',
      'E3.WP',
    ]);
    expect(result.criteria.find((criterion) => criterion.code === 'E3.WC')?.met).toBe(true);
    expect(result.criteria.find((criterion) => criterion.code === 'E3.WG')?.met).toBe(false);
  });

  it('treats missing criteria as not met', async () => {
    mockedGemini.mockResolvedValue({ criteria: [], mistakes: [], tip: '', safeguarding: false });

    const result = await service.gradeParagraph({
      level: 'ENTRY3',
      prompt: 'Write.',
      paragraph: 'One paragraph.',
    });

    expect(result.criteria.every((criterion) => criterion.met === false)).toBe(true);
  });
});

describe('MockGradingService.gradeSpeaking', () => {
  const service = new MockGradingService();
  const OLD_KEY = process.env.GEMINI_API_KEY;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.GEMINI_API_KEY = 'test';
  });
  afterAll(() => {
    process.env.GEMINI_API_KEY = OLD_KEY;
  });

  it('sends the recording itself to the speaking models and keeps the spoken transcript', async () => {
    mockedGemini.mockResolvedValue({ score: 140, feedback: 'Good.', criteria: [], transcript: 'I go there yesterday' });
    const result = await service.gradeSpeaking({ prompt: 'What did you do?', audio: Buffer.from('mp3'), mimeType: 'audio/mpeg', maxMarks: 5 });

    const [parts, options] = mockedGemini.mock.calls[0];
    expect(parts[0]).toEqual({ inline_data: { mime_type: 'audio/mpeg', data: Buffer.from('mp3').toString('base64') } });
    expect(options.models).toEqual(['gemini-3.8-flash', 'gemini-3.6-flash']);
    expect(result).toEqual({ score: 100, feedback: 'Good.', criteria: [], transcript: 'I go there yesterday' });
  });

  it('tries again when Gemini fails, then succeeds', async () => {
    service.retryDelayMs = 0;
    mockedGemini.mockRejectedValueOnce(new Error('busy')).mockResolvedValueOnce({ score: 50, feedback: 'OK.', criteria: [], transcript: 'hello' });
    await expect(service.gradeSpeaking({ prompt: 'q', audio: Buffer.from('x'), mimeType: 'audio/wav', maxMarks: 5 })).resolves.toMatchObject({ score: 50 });
    expect(mockedGemini).toHaveBeenCalledTimes(2);
  });

  it('gives up after three tries and returns null, so nothing is invented', async () => {
    service.retryDelayMs = 0;
    mockedGemini.mockRejectedValue(new Error('down'));
    await expect(service.gradeSpeaking({ prompt: 'q', audio: Buffer.from('x'), mimeType: 'audio/wav', maxMarks: 5 })).resolves.toBeNull();
    expect(mockedGemini).toHaveBeenCalledTimes(3);
  });
});
