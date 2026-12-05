import { parseCorrections, proofreadResults } from './proofread';

describe('proofreadResults', () => {
  const corrections = 'recieve -> receive\nbeleive -> believe';

  it('counts a mistake as fixed when the right word is present and the wrong one is gone', () => {
    expect(proofreadResults(corrections, 'I receive the letter.').results[0]).toBe(true);
  });

  it('does not count a mistake that is still there', () => {
    expect(proofreadResults(corrections, 'I recieve the letter.').results[0]).toBe(false);
  });

  it('does not count when the wrong word is left in next to the right one', () => {
    expect(proofreadResults(corrections, 'I recieve and receive it.').results[0]).toBe(false);
  });

  it('matches exactly, as whole words', () => {
    expect(proofreadResults('recieve -> receive', 'I receive it.').fixed).toBe(1);
    // "received" is a different word, and capitals matter in proofreading.
    expect(proofreadResults('recieve -> receive', 'I received it.').fixed).toBe(0);
    expect(proofreadResults('recieve -> receive', 'I RECEIVE it.').fixed).toBe(0);
    expect(proofreadResults('recieve -> receive', 'I recieve it.').fixed).toBe(0);
  });

  it('scores each correction separately', () => {
    const result = proofreadResults(corrections, 'I receive it but I still beleive it.');
    expect(result.total).toBe(2);
    expect(result.fixed).toBe(1);
    expect(result.results).toEqual([true, false]);
  });

  it('ignores malformed correction lines', () => {
    expect(parseCorrections('recieve -> receive\nnot a correction')).toEqual([
      { wrong: 'recieve', right: 'receive' },
    ]);
  });
});

describe('proofreadResults: capitals and punctuation', () => {
  it('counts capital-letter and punctuation fixes', () => {
    const key = 'london -> London\ncome. -> come?';
    expect(proofreadResults(key, 'I live in London. Can you come?').fixed).toBe(2);
    expect(proofreadResults(key, 'I live in london. Can you come.').fixed).toBe(0);
  });
});
