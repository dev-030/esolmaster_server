import { Injectable, Logger } from '@nestjs/common';
import type { EntryType } from 'src/database/prisma-client/enums';
import { geminiJson } from 'src/common/gemini';
import {
  combineCriterionResults,
  CriterionJudgement,
  LevelWritingCriteria,
  splitParagraphs,
  validateMistakes,
  writingCriteriaFor,
  WritingMistake,
} from './writing-criteria';

export interface AutoMarkResult {
  score: number;
  feedback: string;
  criteria: { name: string; score: number; comment: string }[];
}

export type WritingMarkDetail = {
  version: 2;
  level: EntryType;
  criteria: { code: string; wording: string; met: boolean; evidence: string }[];
  mistakes: WritingMistake[];
  paragraphs?: {
    index: number;
    criteria: CriterionJudgement[];
    mistakes: WritingMistake[];
  }[];
  safeguarding: boolean;
};

export type WritingMarkResult = {
  score: number;
  feedback: string;
  detail: WritingMarkDetail;
};

export type WritingParagraphResult = {
  criteria: { code: string; wording: string; met: boolean; evidence: string }[];
  mistakes: WritingMistake[];
  tip: string;
  safeguarding: boolean;
};

const CRITERIA_SCHEMA = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties: {
      code: { type: 'STRING' },
      met: { type: 'BOOLEAN' },
      evidence: { type: 'STRING' },
    },
    required: ['code', 'met', 'evidence'],
  },
};

const MISTAKES_SCHEMA = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties: {
      text: { type: 'STRING' },
      code: { type: 'STRING' },
      hint: { type: 'STRING' },
      correction: { type: 'STRING' },
    },
    required: ['text', 'code', 'hint', 'correction'],
  },
};

const FEEDBACK_SCHEMA = {
  type: 'OBJECT',
  properties: {
    wellDone: { type: 'STRING' },
    nextSteps: { type: 'STRING' },
  },
  required: ['wellDone', 'nextSteps'],
};

const WHOLE_WRITING_SCHEMA = {
  type: 'OBJECT',
  properties: {
    criteria: CRITERIA_SCHEMA,
    mistakes: MISTAKES_SCHEMA,
    feedback: FEEDBACK_SCHEMA,
    safeguarding: { type: 'BOOLEAN' },
  },
  required: ['criteria', 'mistakes', 'feedback', 'safeguarding'],
};

const PARAGRAPH_WRITING_SCHEMA = {
  type: 'OBJECT',
  properties: {
    paragraphs: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          index: { type: 'NUMBER' },
          criteria: CRITERIA_SCHEMA,
          mistakes: MISTAKES_SCHEMA,
        },
        required: ['index', 'criteria', 'mistakes'],
      },
    },
    wholeTask: CRITERIA_SCHEMA,
    feedback: FEEDBACK_SCHEMA,
    safeguarding: { type: 'BOOLEAN' },
  },
  required: ['paragraphs', 'wholeTask', 'feedback', 'safeguarding'],
};

const SPEAKING_SCHEMA = {
  type: 'OBJECT',
  properties: {
    score: {
      type: 'NUMBER',
      description: 'Percentage of the maximum marks earned, 0 to 100',
    },
    feedback: {
      type: 'STRING',
      description: 'Two or three sentences of learner-friendly feedback',
    },
    criteria: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          name: { type: 'STRING' },
          score: { type: 'NUMBER' },
          comment: { type: 'STRING' },
        },
        required: ['name', 'score', 'comment'],
      },
    },
  },
  required: ['score', 'feedback', 'criteria'],
};

const PARAGRAPH_CHECK_SCHEMA = {
  type: 'OBJECT',
  properties: {
    criteria: CRITERIA_SCHEMA,
    mistakes: MISTAKES_SCHEMA,
    tip: { type: 'STRING' },
    safeguarding: { type: 'BOOLEAN' },
  },
  required: ['criteria', 'mistakes', 'tip', 'safeguarding'],
};

const SPEAKING_AUDIO_SCHEMA = {
  ...SPEAKING_SCHEMA,
  properties: {
    ...SPEAKING_SCHEMA.properties,
    transcript: {
      type: 'STRING',
      description: 'What the learner said, word for word, mistakes kept exactly as spoken',
    },
  },
  required: ['score', 'feedback', 'criteria', 'transcript'],
};

// 3.8 Flash kept every planted mistake in the Dec 2026 test; 3.6 Flash is the backup.
const SPEAKING_MODELS = ['gemini-3.8-flash', 'gemini-3.6-flash'];
const SPEAKING_TRIES = 3;

@Injectable()
export class MockGradingService {
  private readonly logger = new Logger(MockGradingService.name);
  /** Wait before the 2nd and 3rd speaking tries (doubles each time); tests set it to 0. */
  retryDelayMs = 1500;

  /**
   * Mark a speaking answer by sending the learner's recording itself to Gemini, so it hears
   * pronunciation and fluency as well as the words. Returns null when it cannot be marked.
   */
  async gradeSpeaking(input: {
    prompt: string;
    audio: Buffer;
    mimeType: string;
    maxMarks: number;
    level?: string;
  }): Promise<(AutoMarkResult & { transcript: string }) | null> {
    if (!process.env.GEMINI_API_KEY) {
      this.logger.warn('GEMINI_API_KEY is not set; speaking was not marked.');
      return null;
    }
    // TODO(teacher criteria): replace the general guidance below with the teacher's speaking criteria per level.
    const instructions = `You are a UK ESOL examiner marking a learner's spoken answer in a mock exam.
Level: ${input.level ?? 'not given'}
Examiner's question and task:
${input.prompt}
Maximum marks: ${input.maxMarks}

Listen to the recording and mark it fairly for this level:
- task achievement: did they answer the question and cover the task points?
- grammar and vocabulary;
- pronunciation: can a listener understand them easily?
- fluency: do they speak in connected phrases, or with long pauses?
Give a score from 0 to 100 (the percentage of the maximum marks earned). Silence, noise, another language or an off-topic answer scores 0. Do not inflate marks.
Write the transcript exactly as spoken, keeping every mistake; never correct the learner's words.
Feedback: two or three short, plain sentences to the learner.
Return the JSON object only.`;
    // Each try already fails over between the models; a short wait helps when Gemini is busy.
    for (let attempt = 1; attempt <= SPEAKING_TRIES; attempt += 1) {
      try {
        const parsed = await geminiJson<{ score?: number; feedback?: string; criteria?: any[]; transcript?: string }>(
          [
            { inline_data: { mime_type: input.mimeType, data: input.audio.toString('base64') } },
            { text: instructions },
          ],
          {
            schema: SPEAKING_AUDIO_SCHEMA,
            timeoutMs: 120_000,
            models: process.env.GEMINI_SPEAKING_MODELS
              ? process.env.GEMINI_SPEAKING_MODELS.split(',').map((model) => model.trim()).filter(Boolean)
              : SPEAKING_MODELS,
          },
        );
        return {
          score: Math.max(0, Math.min(100, Math.round(Number(parsed.score) || 0))),
          feedback: String(parsed.feedback || '').trim(),
          criteria: Array.isArray(parsed.criteria) ? parsed.criteria : [],
          transcript: String(parsed.transcript || '').trim(),
        };
      } catch (error) {
        this.logger.warn(`Speaking marking try ${attempt} of ${SPEAKING_TRIES} failed: ${error instanceof Error ? error.message : String(error)}`);
        if (attempt < SPEAKING_TRIES) await new Promise((resolve) => setTimeout(resolve, this.retryDelayMs * attempt));
      }
    }
    this.logger.error('Speaking marking failed after every try.');
    return null;
  }

  /**
   * Mark writing against the teacher's level criteria and SPaG codes.
   * Entry 1–2 are marked as one whole task; Entry 3–Level 2 are marked
   * paragraph by paragraph and then combined with the whole-task check.
   */
  async gradeWriting(input: {
    level: EntryType;
    prompt: string;
    responseText: string;
    maxMarks: number;
    keywords?: string[];
    expectedAnswer?: string;
  }): Promise<WritingMarkResult> {
    const config = writingCriteriaFor(input.level);
    const fallback = this.writingFallback(config, input);
    if (!process.env.GEMINI_API_KEY) {
      this.logger.warn(
        'GEMINI_API_KEY is not set; writing marking used the keyword fallback.',
      );
      return fallback;
    }

    try {
      const paragraphs =
        config.mode === 'paragraph' ? splitParagraphs(input.responseText) : [];
      const schema =
        config.mode === 'paragraph'
          ? PARAGRAPH_WRITING_SCHEMA
          : WHOLE_WRITING_SCHEMA;
      const parsed = await geminiJson<any>(
        [{ text: this.writingPrompt(config, input, paragraphs) }],
        { schema },
      );

      if (config.mode === 'paragraph') {
        const rawParagraphs = Array.isArray(parsed?.paragraphs)
          ? parsed.paragraphs
          : [];
        const rawFor = (index: number) =>
          rawParagraphs.find((item: any) => Number(item?.index) === index + 1) ??
          rawParagraphs[index];

        const paragraphCriteria = paragraphs.map((_, index) =>
          this.judgements(rawFor(index)?.criteria),
        );
        const combined = combineCriterionResults(
          config,
          paragraphCriteria,
          this.judgements(parsed?.wholeTask),
        );

        const mistakes: WritingMistake[] = [];
        const paragraphDetails = paragraphs.map((text, index) => {
          const kept = validateMistakes(
            rawFor(index)?.mistakes,
            text,
            config.codes,
            config.mistakeLimit,
          );
          mistakes.push(...kept);
          return { index: index + 1, criteria: paragraphCriteria[index], mistakes: kept };
        });

        return this.finishWriting(config, combined, mistakes, parsed, {
          paragraphs: paragraphDetails,
        });
      }

      const combined = combineCriterionResults(
        config,
        [],
        this.judgements(parsed?.criteria),
      );
      const mistakes = validateMistakes(
        parsed?.mistakes,
        input.responseText,
        config.codes,
        config.mistakeLimit,
      );
      return this.finishWriting(config, combined, mistakes, parsed);
    } catch (error) {
      this.logger.error(
        `Writing marking failed, using keyword fallback: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return fallback;
    }
  }

  /**
   * Mark one paragraph for Entry 3–Level 2 practice. One Gemini call returns
   * the paragraph criteria, SPaG mistakes and one tip for the next paragraph.
   */
  async gradeParagraph(input: {
    level: EntryType;
    prompt: string;
    paragraph: string;
    previousParagraphs?: string[];
  }): Promise<WritingParagraphResult> {
    const config = writingCriteriaFor(input.level);
    const paragraphCriteria = config.criteria.filter(
      (criterion) =>
        criterion.marked === 'paragraph' || criterion.marked === 'both',
    );

    const codeKey = config.codes
      .map((code) => `- ${code}: ${this.spagMeaning(code)}`)
      .join('\n');

    const previous = (input.previousParagraphs ?? []).filter(Boolean);
    const prompt = `You are an ESOL Master writing marker for UK adult ESOL. Mark one paragraph only against the criteria and rules below. Return the JSON object only.

Level: ${config.level}
Suggested length for the whole task: ${config.suggestedLength}
Accuracy expected: ${config.accuracy}

TASK GIVEN TO THE LEARNER:
"""
${input.prompt}
"""

${
  previous.length
    ? `PREVIOUS PARAGRAPHS (for context only; do not mark them):
${previous
        .map((text, index) => `--- Earlier paragraph ${index + 1} ---\n${text}`)
        .join('\n\n')}`
    : 'This is the first paragraph.'
}

PARAGRAPH TO MARK:
"""
${input.paragraph}
"""

PARAGRAPH CRITERIA (every code must appear exactly once):
${paragraphCriteria
  .map((criterion) => `- ${criterion.code}: ${criterion.wording} (${criterion.strand})`)
  .join('\n')}

SPaG CODE KEY:
${codeKey}

MARKING RULES:
${this.writingRules(config)
  .map((rule) => `- ${rule}`)
  .join('\n')}

Return JSON with:
- "criteria": every paragraph criterion, judged once for this paragraph, as {"code", "met", "evidence"}.
- "mistakes": at most ${config.mistakeLimit} for this paragraph, as {"text", "code", "hint", "correction"}.
- "tip": one short sentence for the next paragraph.
- "safeguarding": true or false.

Each mistake's "text" must be copied exactly from this paragraph. Each "correction" must be the corrected version of that underlined part only.`;

    const parsed = await geminiJson<any>([{ text: prompt }], {
      schema: PARAGRAPH_CHECK_SCHEMA,
    });
    const raw = this.judgements(parsed?.criteria);

    return {
      criteria: paragraphCriteria.map((criterion) => {
        const judged = raw.find((item) => item.code === criterion.code);
        return {
          code: criterion.code,
          wording: criterion.wording,
          met: Boolean(judged?.met),
          evidence: String(judged?.evidence ?? '').trim(),
        };
      }),
      mistakes: validateMistakes(
        parsed?.mistakes,
        input.paragraph,
        config.codes,
        config.mistakeLimit,
      ),
      tip: String(parsed?.tip ?? '').trim(),
      safeguarding: Boolean(parsed?.safeguarding),
    };
  }

  private finishWriting(
    config: LevelWritingCriteria,
    criteria: WritingMarkDetail['criteria'],
    mistakes: WritingMistake[],
    parsed: any,
    extra: { paragraphs?: WritingMarkDetail['paragraphs'] } = {},
  ): WritingMarkResult {
    const met = criteria.filter((criterion) => criterion.met).length;
    const score = criteria.length
      ? Math.round((100 * met) / criteria.length)
      : 0;
    const wellDone = String(parsed?.feedback?.wellDone ?? '').trim();
    const nextSteps = String(parsed?.feedback?.nextSteps ?? '').trim();
    const feedback = [
      wellDone ? `Well done: ${wellDone}` : '',
      nextSteps ? `Next steps: ${nextSteps}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    return {
      score,
      feedback,
      detail: {
        version: 2,
        level: config.level,
        criteria,
        mistakes,
        safeguarding: Boolean(parsed?.safeguarding),
        ...extra,
      },
    };
  }

  private writingFallback(
    config: LevelWritingCriteria,
    input: { responseText: string; keywords?: string[]; expectedAnswer?: string },
  ): WritingMarkResult {
    const keyword = this.keywordGrade(input);
    return {
      score: keyword.score,
      feedback: keyword.feedback,
      detail: {
        version: 2,
        level: config.level,
        criteria: config.criteria.map((criterion) => ({
          code: criterion.code,
          wording: criterion.wording,
          met: false,
          evidence: '',
        })),
        mistakes: [],
        safeguarding: false,
      },
    };
  }

  private judgements(value: unknown): CriterionJudgement[] {
    if (!Array.isArray(value)) return [];
    return value
      .filter((item) => item && typeof item === 'object')
      .map((item: any) => ({
        code: String(item.code ?? '').trim(),
        met: Boolean(item.met),
        evidence: String(item.evidence ?? '').trim(),
      }))
      .filter((item) => item.code);
  }

  private writingRules(config: LevelWritingCriteria): string[] {
    return [
      'Use British English spelling as correct (colour, organise, travelled).',
      "Copy the learner's text exactly. Never change, tidy or rewrite it.",
      'Use one code per mistake: the code that best explains what the learner must change.',
      `Use only these codes: ${config.codes.join(', ')}. Do not use any other code.`,
      `Mark at most ${config.mistakeLimit} mistakes per ${config.mistakeUnit}. If there are more, mark first those that most affect meaning, then the most frequent type.`,
      'Do not mark names of people or places as spelling mistakes unless clearly wrong for a well-known place.',
      'For each mistake, write a hint: one short sentence that helps the learner find the fix without giving the answer. The correction must cover only the underlined part.',
      `Judge every criterion as Met or Not yet, with a short quote from the learner's writing as evidence. Quote the learner's words exactly.`,
      config.level === 'ENTRY1' || config.level === 'ENTRY2'
        ? 'Learner feedback: use very short, simple sentences with no grammar terms. Be encouraging and specific.'
        : 'Learner feedback: simple grammar terms are allowed. Be encouraging and specific.',
      'Use the criterion wording, never the code, when writing feedback for the learner.',
      'If the writing suggests anyone may be at risk of harm, set safeguarding to true, mark as normal, and do not comment on it in the feedback.',
      'Do not fail a criterion just because the answer is shorter or longer than the suggested length.',
    ];
  }

  private writingPrompt(
    config: LevelWritingCriteria,
    input: { prompt: string; responseText: string; maxMarks: number },
    paragraphs: string[],
  ): string {
    const paragraphLevel = config.mode === 'paragraph';
    const listFor = (marked: string) =>
      config.criteria
        .filter((criterion) =>
          marked === 'paragraph'
            ? criterion.marked === 'paragraph' || criterion.marked === 'both'
            : criterion.marked === 'whole' || criterion.marked === 'both',
        )
        .map((criterion) => `- ${criterion.code}: ${criterion.wording} (${criterion.strand})`)
        .join('\n');

    const codeKey = config.codes
      .map((code) => `- ${code}: ${this.spagMeaning(code)}`)
      .join('\n');

    const paragraphBlock = paragraphLevel
      ? `The learner wrote ${paragraphs.length} paragraph${paragraphs.length === 1 ? '' : 's'}. Judge each paragraph on its own, then judge the whole task.

${paragraphs
  .map((paragraph, index) => `--- Paragraph ${index + 1} ---\n${paragraph}`)
  .join('\n\n')}`
      : `Learner's writing:
"""
${input.responseText}
"""`;

    const rules = this.writingRules(config);

    return `You are an ESOL Master writing marker for UK adult ESOL. Mark exactly against the criteria and rules below. Return the JSON object only.

Level: ${config.level}
Suggested length: ${config.suggestedLength}
Accuracy expected: ${config.accuracy}
This question is worth ${input.maxMarks} mark${input.maxMarks === 1 ? '' : 's'}; the percentage of criteria met is scaled to those marks.

TASK GIVEN TO THE LEARNER:
"""
${input.prompt}
"""

${paragraphBlock}

CRITERIA TO JUDGE (every code must appear exactly once):
${
  paragraphLevel
    ? `Paragraph criteria (judge in each paragraph):\n${listFor('paragraph')}\n\nWhole-task criteria (judge once on the finished text):\n${listFor('whole')}`
    : `Whole-task criteria (judge once):\n${listFor('whole')}`
}

SPaG CODE KEY:
${codeKey}

MARKING RULES:
${rules.map((rule) => `- ${rule}`).join('\n')}

${
  paragraphLevel
    ? `Return JSON with:
- "paragraphs": one object per paragraph, in order, with "index" (1-based), "criteria" (the paragraph criteria for that paragraph) and "mistakes" (at most ${config.mistakeLimit} for that paragraph).
- "wholeTask": the whole-task criteria, judged once on the finished text. For a "both" criterion, also judge it per paragraph above and in this whole-task check.
- "feedback": {"wellDone": "...", "nextSteps": "..."}.
- "safeguarding": true or false.`
    : `Return JSON with:
- "criteria": every criterion, judged once, as {"code", "met", "evidence"}.
- "mistakes": at most ${config.mistakeLimit} for the task, as {"text", "code", "hint", "correction"}.
- "feedback": {"wellDone": "...", "nextSteps": "..."}.
- "safeguarding": true or false.`
}

Each mistake's "text" must be copied exactly from the learner's writing. Each "correction" must be the corrected version of that underlined part only.`;
  }

  private spagMeaning(code: string): string {
    const meanings: Record<string, string> = {
      Sp: 'Spelling',
      C: 'Capital letter missing or not needed',
      P: 'Punctuation',
      Gr: 'Grammar (wrong form or agreement)',
      T: 'Wrong tense',
      WW: 'Wrong word',
      WO: 'Word order',
      '^': 'Word missing',
      X: 'Extra word: remove it',
      '//': 'Start a new paragraph here',
      '?': 'Meaning not clear',
      R: 'Too formal or too informal',
    };
    return meanings[code] ?? code;
  }

  private keywordGrade(input: {
    expectedAnswer?: string;
    keywords?: string[];
    responseText: string;
  }): AutoMarkResult {
    const candidates = [
      ...(input.keywords ?? []),
      ...(input.expectedAnswer ? [input.expectedAnswer] : []),
    ]
      .map((value) => value.trim())
      .filter(Boolean);

    if (!candidates.length) {
      return {
        score: 0,
        feedback:
          'Automatic marking could not run for this response. No expected answer or key points were configured.',
        criteria: [],
      };
    }

    const normalise = (value: string) =>
      value.toLowerCase().replace(/[^a-z0-9\s']/g, ' ').replace(/\s+/g, ' ').trim();
    const response = normalise(input.responseText);
    // Match from a word start so "work" counts "working" but not "homework". normalise() leaves only [a-z0-9' ].
    const hasWord = (word: string) => new RegExp(`(^| )${word}`).test(response);
    const matched = candidates.filter((candidate) => {
      const words = normalise(candidate).split(' ').filter((word) => word.length > 2);
      if (!words.length) return hasWord(normalise(candidate));
      return words.every(hasWord);
    });

    const score = Math.round((matched.length / candidates.length) * 100);
    return {
      score,
      feedback: `Matched ${matched.length} of ${candidates.length} required key point${
        candidates.length === 1 ? '' : 's'
      }.`,
      criteria: candidates.map((candidate) => ({
        name: candidate,
        score: matched.includes(candidate) ? 100 : 0,
        comment: matched.includes(candidate) ? 'Included' : 'Not found',
      })),
    };
  }
}
