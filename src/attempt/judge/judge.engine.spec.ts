import { gapResults, judgeAnswer } from './judge.engine';

describe('judgeAnswer', () => {
  it('marks True/False answers against the stored option', () => {
    const config = { options: ['TRUE', 'FALSE'], correctIndex: 1 };
    expect(judgeAnswer('TRUE_FALSE', config, 'FALSE')).toBe(true);
    expect(judgeAnswer('TRUE_FALSE', config, 'TRUE')).toBe(false);
  });

  it('needs every correct option, and only those, for a choose-2 question', () => {
    const config = { options: ['a passport', 'a bank statement', 'a council tax letter'], correctIndex: 1, correctIndexes: [1, 2] };
    expect(judgeAnswer('MCQ', config, ['A council tax letter', 'a bank statement'])).toBe(true);
    expect(judgeAnswer('MCQ', config, ['a bank statement'])).toBe(false);
    expect(judgeAnswer('MCQ', config, ['a bank statement', 'a passport'])).toBe(false);
    expect(judgeAnswer('MCQ', config, 'a bank statement')).toBe(false);
  });

  it('accepts listed alternatives and, when asked, small spelling slips but not wrong numbers', () => {
    const config = { answer: 'post office', acceptedAnswers: 'the post office', ignoreSpelling: true };
    expect(judgeAnswer('QUESTION_ANSWER', config, 'Post Ofice')).toBe(true);
    expect(judgeAnswer('QUESTION_ANSWER', config, 'the post office.')).toBe(true);
    expect(judgeAnswer('QUESTION_ANSWER', config, 'bank')).toBe(false);
    const price = { answer: '£1.50', acceptedAnswers: 'one pound fifty', ignoreSpelling: true };
    expect(judgeAnswer('QUESTION_ANSWER', price, '1.50')).toBe(true);
    expect(judgeAnswer('QUESTION_ANSWER', price, '1.60')).toBe(false);
    expect(judgeAnswer('QUESTION_ANSWER', price, 'one pound fifty')).toBe(true);
    expect(judgeAnswer('QUESTION_ANSWER', { answer: 'Dan' }, 'Dann')).toBe(false);
  });

  it('marks a True / False / Not given question against the stored option', () => {
    const config = { options: ['TRUE', 'FALSE', 'NOT GIVEN'], correctIndex: 2 };
    expect(judgeAnswer('TRUE_FALSE', config, 'NOT GIVEN')).toBe(true);
    expect(judgeAnswer('TRUE_FALSE', config, 'FALSE')).toBe(false);
  });

  it('marks multi-gap short answers with alternatives in reading order', () => {
    const config = {
      question: 'Day | Class\nMonday | __\n__ | Art',
      gapAnswers: ['Tuesday / Tues', '10am'],
    };
    expect(gapResults(config, ['Tuesday', '10am'])).toEqual([true, true]);
    expect(judgeAnswer('QUESTION_ANSWER', config, ['Tues', '10am'])).toBe(true);
    expect(judgeAnswer('QUESTION_ANSWER', config, ['Monday', '10am'])).toBe(false);
    expect(judgeAnswer('QUESTION_ANSWER', config, ['Tuesday'])).toBe(false);
    expect(judgeAnswer('QUESTION_ANSWER', config, 'Tuesday')).toBe(false);
  });

  it('applies mark-for-meaning to every gap', () => {
    const config = { gapAnswers: ['Art', 'Science'], ignoreSpelling: true };
    expect(judgeAnswer('QUESTION_ANSWER', config, ['Art', 'Sciense'])).toBe(true);
    expect(judgeAnswer('QUESTION_ANSWER', config, ['Art', 'Maths'])).toBe(false);
  });
});
