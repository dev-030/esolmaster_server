import {
  combineCriterionResults,
  splitParagraphs,
  validateMistakes,
  WRITING_CRITERIA,
  writingCriteriaFor,
} from './writing-criteria';

const level3 = WRITING_CRITERIA.ENTRY3;

const judgement = (code: string, met: boolean, evidence = '') => ({
  code,
  met,
  evidence,
});

const paragraph = (codes: { code: string; met: boolean }[]) =>
  codes.map(({ code, met }) => judgement(code, met, `${code} quote`));

describe('combineCriterionResults', () => {
  it('marks a paragraph criterion met in 2 of 3 paragraphs', () => {
    const result = combineCriterionResults(
      level3,
      [
        paragraph([{ code: 'E3.WC', met: true }]),
        paragraph([{ code: 'E3.WC', met: true }]),
        paragraph([{ code: 'E3.WC', met: false }]),
      ],
      [],
    );
    expect(result.find((item) => item.code === 'E3.WC')?.met).toBe(true);
  });

  it('does not mark a paragraph criterion met in only 1 of 3 paragraphs', () => {
    const result = combineCriterionResults(
      level3,
      [
        paragraph([{ code: 'E3.WC', met: true }]),
        paragraph([{ code: 'E3.WC', met: false }]),
        paragraph([{ code: 'E3.WC', met: false }]),
      ],
      [],
    );
    expect(result.find((item) => item.code === 'E3.WC')?.met).toBe(false);
  });

  it('needs both the paragraph majority and the whole-task check for "both"', () => {
    const paragraphs = [
      paragraph([{ code: 'E3.WO', met: true }]),
      paragraph([{ code: 'E3.WO', met: true }]),
      paragraph([{ code: 'E3.WO', met: false }]),
    ];

    const withoutWhole = combineCriterionResults(level3, paragraphs, [
      judgement('E3.WO', false, 'whole quote'),
    ]);
    expect(withoutWhole.find((item) => item.code === 'E3.WO')?.met).toBe(false);

    const withWhole = combineCriterionResults(level3, paragraphs, [
      judgement('E3.WO', true, 'whole quote'),
    ]);
    expect(withWhole.find((item) => item.code === 'E3.WO')?.met).toBe(true);
  });

  it('judges a whole-task criterion once', () => {
    const result = combineCriterionResults(
      level3,
      [paragraph([{ code: 'E3.WT', met: false }])],
      [judgement('E3.WT', true, 'covers everything')],
    );
    expect(result.find((item) => item.code === 'E3.WT')).toMatchObject({
      met: true,
      evidence: 'covers everything',
    });
  });

  it('handles a single paragraph', () => {
    const result = combineCriterionResults(
      level3,
      [
        paragraph([
          { code: 'E3.WC', met: true },
          { code: 'E3.WO', met: true },
        ]),
      ],
      [judgement('E3.WO', true)],
    );
    expect(result.find((item) => item.code === 'E3.WC')?.met).toBe(true);
    expect(result.find((item) => item.code === 'E3.WO')?.met).toBe(true);
  });

  it('treats missing criteria as not met and always returns the level list', () => {
    const result = combineCriterionResults(level3, [], []);
    expect(result).toHaveLength(level3.criteria.length);
    expect(result.every((item) => item.met === false)).toBe(true);
  });
});

describe('validateMistakes', () => {
  const text = 'I recieve the letter on saturday.';

  it('drops a mistake whose text is not in the learner answer', () => {
    expect(
      validateMistakes(
        [{ text: 'restaurant', code: 'Sp', hint: '', correction: 'restaurant' }],
        text,
        ['Sp'],
        6,
      ),
    ).toEqual([]);
  });

  it('drops a code that is not allowed at the level', () => {
    expect(
      validateMistakes(
        [{ text: 'recieve', code: 'Gr', hint: '', correction: 'receive' }],
        text,
        ['Sp', 'C'],
        6,
      ),
    ).toEqual([]);
  });

  it('keeps allowed mistakes and caps the list at the limit', () => {
    const mistakes = [
      { text: 'recieve', code: 'Sp', hint: 'h1', correction: 'receive' },
      { text: 'saturday', code: 'C', hint: 'h2', correction: 'Saturday' },
      { text: 'letter', code: 'Sp', hint: 'h3', correction: 'letter' },
    ];
    const kept = validateMistakes(mistakes, text, ['Sp', 'C'], 2);
    expect(kept.map((item) => item.text)).toEqual(['recieve', 'saturday']);
    expect(kept[0]).toMatchObject({ hint: 'h1', correction: 'receive' });
  });
});

describe('writing criteria data', () => {
  it('uses whole-task marking at Entry 1 and 2', () => {
    expect(WRITING_CRITERIA.ENTRY1.mode).toBe('whole');
    expect(WRITING_CRITERIA.ENTRY2.mode).toBe('whole');
    expect(WRITING_CRITERIA.ENTRY1.criteria.every((item) => item.marked === 'whole')).toBe(true);
  });

  it('falls back to Entry 2 for an unknown level', () => {
    expect(writingCriteriaFor('NOPE' as any)).toBe(WRITING_CRITERIA.ENTRY2);
  });
});

describe('splitParagraphs', () => {
  it('ignores greeting and sign-off lines', () => {
    const letter =
      'Dear Sam,\n\nI am writing to tell you about the new sports centre in our town.\n\n' +
      'It has a big pool, a gym and classes for children every Saturday morning.\n\nBest wishes,\nHodan';
    expect(splitParagraphs(letter)).toHaveLength(2);
  });

  it('keeps short lines when there is nothing longer', () => {
    expect(splitParagraphs('Bread\nMilk\nEggs')).toEqual(['Bread', 'Milk', 'Eggs']);
  });
});
