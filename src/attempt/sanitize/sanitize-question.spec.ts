import { sanitizeQuestion } from './sanitize-question';

describe('sanitizeQuestion', () => {
  it('keeps exam hints but drops answer keys and the listening script', () => {
    const { config } = sanitizeQuestion({
      id: 'q1',
      type: 'QUESTION_ANSWER',
      config: {
        question: 'Tell me about your town.',
        answer: 'secret',
        rubric: 'secret',
        audioScript: 'secret',
        audioUrl: '/a.wav',
        taskPoints: 'Where it is\nWhat you like',
        prepSeconds: 10,
        speakSeconds: 60,
        targetMin: 40,
        wordLimit: 72,
        taskType: 'Email',
      },
    });
    expect(config).toMatchObject({
      question: 'Tell me about your town.',
      audioUrl: '/a.wav',
      taskPoints: 'Where it is\nWhat you like',
      prepSeconds: 10,
      speakSeconds: 60,
      targetMin: 40,
      wordLimit: 72,
      taskType: 'Email',
    });
    expect(config).not.toHaveProperty('answer');
    expect(config).not.toHaveProperty('rubric');
    expect(config).not.toHaveProperty('audioScript');
  });

  it('keeps the text of a builder instruction line', () => {
    const { config } = sanitizeQuestion({ id: 'i', type: 'INSTRUCTION', config: { question: 'Part 2: Grammar' } });
    expect(config.question).toBe('Part 2: Grammar');
  });

  it('tells a choose-2 question how many to pick without the answers', () => {
    const { config } = sanitizeQuestion({
      id: 'm',
      type: 'MCQ',
      config: { question: 'Which two?', options: ['a', 'b', 'c'], correctIndex: 0, correctIndexes: [0, 2], skillCode: 'E3.LD' },
    });
    expect(config).toMatchObject({ choose: 2, skillCode: 'E3.LD' });
    expect(config).not.toHaveProperty('correctIndexes');
    expect(config).not.toHaveProperty('correctIndex');
  });

  it('keeps the writing source and form fields for the learner', () => {
    const { config } = sanitizeQuestion({
      id: 'w',
      type: 'QUESTION_ANSWER',
      config: { question: 'Reply to the advert.', sourceText: 'Room to rent', sourceImage: 'https://x.test/a.png', formFields: 'Name\nPhone', answer: 'secret' },
    });
    expect(config).toMatchObject({ sourceText: 'Room to rent', sourceImage: 'https://x.test/a.png', formFields: 'Name\nPhone' });
    expect(config).not.toHaveProperty('answer');
  });

  it('never sends multi-gap answer keys to learners', () => {
    const { config } = sanitizeQuestion({
      id: 'g',
      type: 'QUESTION_ANSWER',
      config: {
        question: 'Day | Class\nMonday | __\n__ | Art',
        gapAnswers: ['Tuesday / Tues', '10am'],
        answer: 'secret',
      },
    });
    expect(config).toMatchObject({ question: 'Day | Class\nMonday | __\n__ | Art' });
    expect(config).not.toHaveProperty('gapAnswers');
    expect(config).not.toHaveProperty('answer');
  });

  it('keeps the writing practice flags but strips the answer', () => {
    const { config } = sanitizeQuestion({
      id: 'w',
      type: 'QUESTION_ANSWER',
      config: {
        question: 'Write an email to Sam.',
        writing: true,
        writingLevel: 'ENTRY3',
        answer: 'secret',
      },
    });
    expect(config).toMatchObject({
      question: 'Write an email to Sam.',
      writing: true,
      writingLevel: 'ENTRY3',
    });
    expect(config).not.toHaveProperty('answer');
  });

  it('keeps the proofreading text and list count but strips the corrections', () => {
    const { config } = sanitizeQuestion({
      id: 'p',
      type: 'QUESTION_ANSWER',
      config: {
        question: 'Find and correct the mistakes.',
        taskType: 'proofread',
        proofText: 'I recieve the letter.',
        corrections: 'recieve -> receive',
        listCount: 5,
        answer: 'secret',
      },
    });
    expect(config).toMatchObject({
      proofText: 'I recieve the letter.',
      listCount: 5,
    });
    expect(config).not.toHaveProperty('corrections');
    expect(config).not.toHaveProperty('answer');
  });
});
