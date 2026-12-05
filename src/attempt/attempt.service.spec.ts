import { AttemptService } from './attempt.service';

describe('AttemptService', () => {
  it('does not count instruction blocks as marks', () => {
    const service = new AttemptService({} as any, {} as any, {} as any);
    const result = (service as any).calculateFinalResult({
      score: 1,
      answers: [],
      task: {
        readingContent: null,
        questions: [
          { type: 'INSTRUCTION', config: { marks: 99 } },
          { type: 'MCQ', config: { marks: 1 } },
        ],
      },
    });

    expect(result.isPassed).toBe(true);
  });

  it('lets a student reopen a completed result after the due date', async () => {
    const completed = { id: 'attempt-1', status: 'COMPLETED' };
    const prisma = {
      classScheduledTask: {
        findUnique: jest.fn().mockResolvedValue({
          isActive: true,
          dueAt: new Date('2020-01-01'),
          attempts: [completed],
          classTask: { class: { students: [{ id: 'student-1' }] } },
        }),
      },
      attempt: { upsert: jest.fn() },
    };
    const service = new AttemptService(prisma as any, {} as any, {} as any);

    await expect(
      service.startOrResumeAttempt('student-1', 'scheduled-1'),
    ).resolves.toEqual(completed);
    expect(prisma.attempt.upsert).not.toHaveBeenCalled();
  });

  it('hides listening scripts from students while preserving playable audio', async () => {
    const content = JSON.stringify({
      sections: [{ id: 'section-1', content: 'The answer is Tuesday.', audioUrl: 'https://cdn.test/listening.wav' }],
    });
    const attempt = {
      id: 'attempt-1',
      studentId: 'student-1',
      status: 'IN_PROGRESS',
      task: {
        type: 'LISTENING',
        readingContent: { content },
        questions: [{ id: 'question-1', type: 'MCQ', config: {
          question: 'What day is it?', options: ['Monday', 'Tuesday'],
          correctIndex: 1, audioUrl: 'https://cdn.test/question.wav',
        } }],
      },
      scheduledTask: { classTask: { class: { teacherId: 'teacher-1' } } },
      answers: [],
    };
    const prisma = { attempt: { findUnique: jest.fn().mockResolvedValue(attempt) } };
    const service = new AttemptService(prisma as any, {} as any, {} as any);

    const studentState: any = await service.getAttemptState('attempt-1', { sub: 'student-1', role: 'student' });
    const studentSection = JSON.parse(studentState.task.readingContent.content).sections[0];
    expect(studentSection).toEqual({ id: 'section-1', audioUrl: 'https://cdn.test/listening.wav' });
    expect(studentState.task.questions[0].config).toMatchObject({ audioUrl: 'https://cdn.test/question.wav' });
    expect(studentState.task.questions[0].config).not.toHaveProperty('correctIndex');

    const teacherState: any = await service.getAttemptState('attempt-1', { sub: 'teacher-1', role: 'teacher' });
    expect(teacherState.task.readingContent.content).toBe(content);
    expect(attempt.task.readingContent.content).toBe(content);
  });

  it('does not expose true/false answers while retaining question audio', async () => {
    const attempt = {
      id: 'attempt-2', studentId: 'student-1', status: 'IN_PROGRESS', answers: [],
      task: {
        type: 'READING', readingContent: null,
        questions: [{ id: 'question-2', type: 'TRUE_FALSE', config: {
          question: 'The shop is open.', options: ['TRUE', 'FALSE'],
          correctIndex: 0, audioUrl: 'https://cdn.test/prompt.wav',
        } }],
      },
    };
    const prisma = { attempt: { findUnique: jest.fn().mockResolvedValue(attempt) } };
    const service = new AttemptService(prisma as any, {} as any, {} as any);

    const state: any = await service.getAttemptState('attempt-2', { sub: 'student-1', role: 'student' });
    expect(state.task.questions[0].config).toMatchObject({
      options: ['TRUE', 'FALSE'], audioUrl: 'https://cdn.test/prompt.wav',
    });
    expect(state.task.questions[0].config).not.toHaveProperty('correctIndex');
  });

  it('re-marks writing on the server instead of using the objective judge', async () => {
    const question = {
      id: 'q1',
      type: 'QUESTION_ANSWER',
      config: {
        writing: true,
        writingLevel: 'ENTRY2',
        question: 'Write an email to Sam.',
        marks: 2,
      },
    };
    const attempt = {
      id: 'att-1',
      studentId: 'stu-1',
      status: 'IN_PROGRESS',
      currentQuestionIndex: 0,
      score: 0,
      task: {
        type: 'WRITING',
        readingContent: null,
        xpPerQuestion: 5,
        questions: [question, { id: 'q2', type: 'MCQ', config: { marks: 1 } }],
      },
      answers: [],
    };
    const prisma: any = {
      attempt: {
        findUnique: jest.fn().mockResolvedValue(attempt),
        update: jest.fn().mockResolvedValue({}),
      },
      studentAnswer: {
        create: jest.fn().mockImplementation(({ data }: any) => ({
          id: 'answer-1',
          ...data,
          question,
        })),
      },
      $transaction: jest.fn(async (callback: any) => callback(prisma)),
    };
    const grading = {
      gradeWriting: jest.fn().mockResolvedValue({
        score: 50,
        feedback: '',
        detail: {
          version: 2,
          level: 'ENTRY2',
          criteria: [
            { code: 'E2.WT', wording: 'Give the information', met: true, evidence: 'Hi Sam' },
            { code: 'E2.WO', wording: 'Put it in order', met: false, evidence: '' },
          ],
          mistakes: [],
          safeguarding: false,
        },
      }),
    };
    const service = new AttemptService(prisma as any, {} as any, grading as any);

    await service.processAnswer('att-1', 'stu-1', {
      questionId: 'q1',
      answerData: { text: 'Hi Sam', checks: 3 },
    });

    expect(grading.gradeWriting).toHaveBeenCalledWith(
      expect.objectContaining({
        level: 'ENTRY2',
        responseText: 'Hi Sam',
      }),
    );
    const saved = prisma.studentAnswer.create.mock.calls[0][0].data;
    expect(saved.isCorrect).toBe(false);
    expect(saved.answerData).toMatchObject({
      text: 'Hi Sam',
      checks: 3,
      marking: { version: 2, level: 'ENTRY2' },
    });
  });

  it('marks a writing answer correct when every criterion is met', async () => {
    const question = {
      id: 'q1',
      type: 'QUESTION_ANSWER',
      config: { writing: true, writingLevel: 'ENTRY1', marks: 1, question: 'Write a note.' },
    };
    const attempt = {
      id: 'att-2',
      studentId: 'stu-1',
      status: 'IN_PROGRESS',
      currentQuestionIndex: 0,
      score: 0,
      task: {
        type: 'WRITING',
        readingContent: null,
        xpPerQuestion: 5,
        questions: [question, { id: 'q2', type: 'MCQ', config: { marks: 1 } }],
      },
      answers: [],
    };
    const prisma: any = {
      attempt: { findUnique: jest.fn().mockResolvedValue(attempt), update: jest.fn().mockResolvedValue({}) },
      studentAnswer: {
        create: jest.fn().mockImplementation(({ data }: any) => ({ id: 'answer-1', ...data, question })),
      },
      $transaction: jest.fn(async (callback: any) => callback(prisma)),
    };
    const grading = {
      gradeWriting: jest.fn().mockResolvedValue({
        score: 100,
        feedback: '',
        detail: {
          version: 2,
          level: 'ENTRY1',
          criteria: [
            { code: 'E1.WT', wording: 'Give the information', met: true, evidence: 'Done' },
          ],
          mistakes: [],
          safeguarding: false,
        },
      }),
    };
    const service = new AttemptService(prisma as any, {} as any, grading as any);

    await service.processAnswer('att-2', 'stu-1', {
      questionId: 'q1',
      answerData: { text: 'Done', checks: 0 },
    });

    expect(prisma.studentAnswer.create.mock.calls[0][0].data.isCorrect).toBe(true);
  });
});
