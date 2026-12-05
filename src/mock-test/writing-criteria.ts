import type { EntryType } from 'src/database/prisma-client/enums';

export type WritingMode = 'whole' | 'paragraph';
export type WritingMarked = 'whole' | 'paragraph' | 'both';

export type WritingCriterion = {
  code: string;
  /** The learner-facing wording. Learners never see the code. */
  wording: string;
  strand: string;
  marked: WritingMarked;
};

export type LevelWritingCriteria = {
  level: EntryType;
  mode: WritingMode;
  suggestedLength: string;
  accuracy: string;
  /** SPaG codes allowed at this level. */
  codes: string[];
  mistakeLimit: number;
  mistakeUnit: 'task' | 'paragraph';
  criteria: WritingCriterion[];
};

/** The teacher's SPaG key. It is for tutors; learners see the hint only. */
export const SPAG_CODES: Record<string, string> = {
  Sp: 'Spelling',
  C: 'Capital letter missing or not needed',
  P: 'Punctuation',
  Gr: 'Grammar (wrong form or agreement)',
  T: 'Wrong tense',
  WW: 'Wrong word',
  WO: 'Word order',
  '^': 'Word missing',
  X: 'Extra word: remove it',
  '//': 'Start a new paragraph here (Entry 1–2 only)',
  '?': 'Meaning not clear',
  R: 'Too formal or too informal (Level 1–2 only)',
};

const WHOLE = 'whole' as const;
const PARAGRAPH = 'paragraph' as const;
const BOTH = 'both' as const;

export const WRITING_CRITERIA: Record<EntryType, LevelWritingCriteria> = {
  ENTRY1: {
    level: 'ENTRY1',
    mode: 'whole',
    suggestedLength: '20–40 words',
    accuracy: 'Some mistakes are fine if the meaning is clear',
    codes: ['Sp', 'C', 'P', '^'],
    mistakeLimit: 6,
    mistakeUnit: 'task',
    criteria: [
      { code: 'E1.WT', wording: 'Give the information the task asks for', strand: 'Task', marked: WHOLE },
      { code: 'E1.WO', wording: 'Write your ideas in a sensible order', strand: 'Organisation', marked: WHOLE },
      { code: 'E1.WG', wording: 'Write simple sentences that make sense', strand: 'Grammar', marked: WHOLE },
      { code: 'E1.WV', wording: 'Use common everyday words correctly', strand: 'Vocabulary', marked: WHOLE },
      { code: 'E1.WSp', wording: 'Spell familiar and personal words correctly', strand: 'Spelling', marked: WHOLE },
      { code: 'E1.WP', wording: 'Use capital letters and full stops correctly', strand: 'Punctuation', marked: WHOLE },
    ],
  },
  ENTRY2: {
    level: 'ENTRY2',
    mode: 'whole',
    suggestedLength: '40–80 words',
    accuracy: 'Mostly accurate in simple sentences',
    codes: ['Sp', 'C', 'P', '^', 'Gr', 'T'],
    mistakeLimit: 8,
    mistakeUnit: 'task',
    criteria: [
      { code: 'E2.WT', wording: 'Complete the task with the key information the reader needs', strand: 'Task', marked: WHOLE },
      { code: 'E2.WO', wording: 'Put information in a logical order', strand: 'Organisation', marked: WHOLE },
      { code: 'E2.WC', wording: 'Join ideas with simple linking words (and, but, because, then)', strand: 'Cohesion', marked: WHOLE },
      { code: 'E2.WF', wording: 'Use the right simple format, such as a greeting and sign-off', strand: 'Format', marked: WHOLE },
      { code: 'E2.WG', wording: 'Use simple sentences and the right tense most of the time', strand: 'Grammar', marked: WHOLE },
      { code: 'E2.WSp', wording: 'Spell familiar words correctly', strand: 'Spelling', marked: WHOLE },
      { code: 'E2.WP', wording: 'Use capitals, full stops, question marks and commas in lists', strand: 'Punctuation', marked: WHOLE },
    ],
  },
  ENTRY3: {
    level: 'ENTRY3',
    mode: 'paragraph',
    suggestedLength: '2–3 paragraphs, 100–150 words',
    accuracy: 'Generally accurate; mistakes rarely affect meaning',
    codes: ['Sp', 'C', 'P', 'Gr', 'T', 'WW', 'WO', '^', 'X', '?'],
    mistakeLimit: 6,
    mistakeUnit: 'paragraph',
    criteria: [
      { code: 'E3.WT', wording: 'Cover every part of the task for the reader and purpose', strand: 'Task', marked: WHOLE },
      { code: 'E3.WO', wording: 'Give each paragraph one clear main point', strand: 'Organisation', marked: BOTH },
      { code: 'E3.WC', wording: 'Link sentences and ideas with a range of linking words', strand: 'Cohesion', marked: PARAGRAPH },
      { code: 'E3.WF', wording: 'Use a format and tone that suit the reader', strand: 'Format', marked: PARAGRAPH },
      { code: 'E3.WG', wording: 'Use a range of sentence types and tenses accurately', strand: 'Grammar', marked: PARAGRAPH },
      { code: 'E3.WV', wording: 'Choose words that fit the topic', strand: 'Vocabulary', marked: PARAGRAPH },
      { code: 'E3.WSp', wording: 'Spell common and topic words correctly', strand: 'Spelling', marked: PARAGRAPH },
      { code: 'E3.WP', wording: 'Punctuate sentences accurately, including apostrophes', strand: 'Punctuation', marked: PARAGRAPH },
    ],
  },
  LEVEL1: {
    level: 'LEVEL1',
    mode: 'paragraph',
    suggestedLength: '3–4 paragraphs, 150–250 words',
    accuracy: 'Mostly accurate, including in complex sentences',
    codes: ['Sp', 'C', 'P', 'Gr', 'T', 'WW', 'WO', '^', 'X', '?', 'R'],
    mistakeLimit: 6,
    mistakeUnit: 'paragraph',
    criteria: [
      { code: 'L1.WT', wording: 'Achieve the purpose with relevant detail for the reader', strand: 'Task', marked: WHOLE },
      { code: 'L1.WO', wording: 'Develop ideas in clear paragraphs, each with a topic sentence', strand: 'Organisation', marked: BOTH },
      { code: 'L1.WC', wording: 'Link ideas within and between paragraphs', strand: 'Cohesion', marked: BOTH },
      { code: 'L1.WF', wording: 'Keep formal or informal language consistent and suitable', strand: 'Format', marked: PARAGRAPH },
      { code: 'L1.WG', wording: 'Use complex sentences and a range of tenses accurately', strand: 'Grammar', marked: PARAGRAPH },
      { code: 'L1.WV', wording: 'Use precise and varied vocabulary', strand: 'Vocabulary', marked: PARAGRAPH },
      { code: 'L1.WSp', wording: 'Spell accurately, including less common words', strand: 'Spelling', marked: PARAGRAPH },
      { code: 'L1.WP', wording: 'Use a range of punctuation accurately', strand: 'Punctuation', marked: PARAGRAPH },
    ],
  },
  LEVEL2: {
    level: 'LEVEL2',
    mode: 'paragraph',
    suggestedLength: '4–5 paragraphs, 250–350 words',
    accuracy: 'Accurate, with only occasional slips',
    codes: ['Sp', 'C', 'P', 'Gr', 'T', 'WW', 'WO', '^', 'X', '?', 'R'],
    mistakeLimit: 6,
    mistakeUnit: 'paragraph',
    criteria: [
      { code: 'L2.WT', wording: 'Present information, ideas and opinions convincingly for the purpose and reader', strand: 'Task', marked: WHOLE },
      { code: 'L2.WO', wording: 'Structure an extended text with an introduction, developed paragraphs and a conclusion', strand: 'Organisation', marked: BOTH },
      { code: 'L2.WC', wording: 'Guide the reader through your ideas with a range of linking devices', strand: 'Cohesion', marked: BOTH },
      { code: 'L2.WF', wording: 'Adapt tone and style to the purpose and reader', strand: 'Format', marked: PARAGRAPH },
      { code: 'L2.WG', wording: 'Use a wide range of complex structures accurately', strand: 'Grammar', marked: PARAGRAPH },
      { code: 'L2.WV', wording: 'Use precise, varied and appropriate vocabulary', strand: 'Vocabulary', marked: PARAGRAPH },
      { code: 'L2.WSp', wording: 'Spell accurately, including specialist words', strand: 'Spelling', marked: PARAGRAPH },
      { code: 'L2.WP', wording: 'Use punctuation accurately to make meaning clear', strand: 'Punctuation', marked: PARAGRAPH },
    ],
  },
};

export const writingCriteriaFor = (level: EntryType): LevelWritingCriteria =>
  WRITING_CRITERIA[level] ?? WRITING_CRITERIA.ENTRY2;

export type CriterionJudgement = {
  code: string;
  met: boolean;
  evidence: string;
};

export type WritingCriterionResult = CriterionJudgement & {
  wording: string;
};

export type WritingMistake = {
  text: string;
  code: string;
  hint: string;
  correction: string;
};

/**
 * Combine paragraph marks and the whole-task check using the guide's rules:
 * - 'whole' is judged once;
 * - 'paragraph' is Met in more than half of the paragraphs;
 * - 'both' needs more than half the paragraphs and the whole-task check.
 * A missing result counts as not met.
 */
export function combineCriterionResults(
  config: LevelWritingCriteria,
  paragraphCriteria: CriterionJudgement[][],
  wholeCriteria: CriterionJudgement[],
): WritingCriterionResult[] {
  const paragraphCount = paragraphCriteria.length;
  const wholeByCode = new Map(wholeCriteria.map((item) => [item.code, item]));

  return config.criteria.map((criterion) => {
    const perParagraph = paragraphCriteria.map((list) =>
      list.find((item) => item.code === criterion.code),
    );
    const found = perParagraph.filter(Boolean) as CriterionJudgement[];
    const metCount = found.filter((item) => item.met).length;
    const paragraphMet = paragraphCount > 0 && metCount * 2 > paragraphCount;
    const whole = wholeByCode.get(criterion.code);

    let met = false;
    if (criterion.marked === WHOLE) {
      met = Boolean(whole?.met);
    } else if (criterion.marked === PARAGRAPH) {
      met = paragraphMet;
    } else {
      met = paragraphMet && Boolean(whole?.met);
    }

    const evidence =
      (criterion.marked === WHOLE || criterion.marked === BOTH
        ? whole?.evidence
        : '') ||
      (found.find((item) => item.met) ?? found[0])?.evidence ||
      '';

    return {
      code: criterion.code,
      wording: criterion.wording,
      met,
      evidence: String(evidence).trim(),
    };
  });
}

/**
 * Keep only mistakes the learner can actually see: the quoted text must be in
 * their answer, the code must be allowed at their level, and the list is capped
 * at the level's limit.
 */
export function validateMistakes(
  mistakes: unknown,
  learnerText: string,
  allowedCodes: string[],
  limit: number,
): WritingMistake[] {
  if (!Array.isArray(mistakes) || limit <= 0) return [];
  const allowed = new Set(allowedCodes);
  const seen = new Set<string>();
  const kept: WritingMistake[] = [];

  for (const raw of mistakes) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as any;
    const text = String(item.text ?? '').trim();
    const code = String(item.code ?? '').trim();
    if (!text || !allowed.has(code)) continue;
    if (!learnerText.includes(text)) continue;
    const key = `${code}\u0000${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push({
      text,
      code,
      hint: String(item.hint ?? '').trim(),
      correction: String(item.correction ?? '').trim(),
    });
    if (kept.length >= limit) break;
  }

  return kept;
}

const MIN_PARAGRAPH_WORDS = 8;

/**
 * Split a response into paragraphs on blank lines or single new lines.
 * Short lines (greetings, sign-offs, "Hi Sam,") are not paragraphs: counting them would
 * skew the "more than half of the paragraphs" rule. The whole-task check still sees them.
 */
export function splitParagraphs(text: string): string[] {
  const lines = String(text ?? '')
    .split(/\n\s*\n|\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
  const paragraphs = lines.filter((line) => line.split(/\s+/).length >= MIN_PARAGRAPH_WORDS);
  return paragraphs.length ? paragraphs : lines;
}
