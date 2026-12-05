import { buildAwards, mockMedia, MockTestService } from './mock-test.service';

describe('MockTestService', () => {
  const draft = {
    title: 'Entry 1 practice mock',
    entryType: 'ENTRY1',
    durationMinutes: 65,
    sections: [{ skill: 'READING', title: 'Reading — Task 1', taskId: 'reading-1' }],
  } as any;

  it('saves an admin draft with a reviewed activity', async () => {
    const prisma = {
      task: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'reading-1',
            type: 'READING',
            status: 'APPROVED',
            _count: { questions: 5 },
          },
        ]),
      },
      mockTest: {
        create: jest.fn().mockResolvedValue({ id: 'mock-1' }),
        findUnique: jest.fn().mockResolvedValue({
          id: 'mock-1',
          ...draft,
          status: 'DRAFT',
          sections: [],
        }),
      },
    };
    const service = new MockTestService(prisma as any, {} as any, { grade: jest.fn(), transcribe: jest.fn() } as any);
    await expect(service.create(draft, 'admin-1')).resolves.toMatchObject({
      id: 'mock-1',
      status: 'DRAFT',
    });
    expect(prisma.mockTest.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          createdById: 'admin-1',
          sections: {
            create: [
              expect.objectContaining({
                skill: 'READING',
                taskId: 'reading-1',
                order: 0,
              }),
            ],
          },
        }),
      }),
    );
  });

  it('rejects a mismatched skill or unpublished activity', async () => {
    const prisma = {
      task: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'reading-1',
            type: 'READING',
            status: 'DRAFT',
            _count: { questions: 5 },
          },
        ]),
      },
    };
    const service = new MockTestService(prisma as any, {} as any, { grade: jest.fn(), transcribe: jest.fn() } as any);
    await expect(service.create(draft, 'admin-1')).rejects.toThrow(
      'Choose an approved reading activity',
    );
  });

  it('requires at least one question for an inline writing section', async () => {
    const prisma = { task: { findMany: jest.fn() }, mockTest: { create: jest.fn() } };
    const service = new MockTestService(prisma as any, {} as any, { grade: jest.fn(), transcribe: jest.fn() } as any);
    await expect(
      service.create(
        {
          ...draft,
          sections: [{ skill: 'WRITING', title: 'Writing — Task 1' }],
        },
        'admin-1',
      ),
    ).rejects.toThrow('Add at least one question to the writing section');
    expect(prisma.mockTest.create).not.toHaveBeenCalled();
  });

  it('saves an inline writing section with its questions', async () => {
    const prisma = {
      task: { findMany: jest.fn() },
      mockTest: {
        create: jest.fn().mockResolvedValue({ id: 'mock-2' }),
        findUnique: jest.fn().mockResolvedValue({
          id: 'mock-2',
          status: 'DRAFT',
          title: draft.title,
          entryType: 'ENTRY1',
          durationMinutes: 65,
          sections: [],
        }),
      },
    };
    const service = new MockTestService(prisma as any, {} as any, { grade: jest.fn(), transcribe: jest.fn() } as any);
    await service.create(
      {
        ...draft,
        sections: [
          {
            skill: 'WRITING',
            title: 'Writing — Task 1',
            content: {
              mode: 'INLINE',
              questions: [
                {
                  id: 'w1',
                  type: 'QUESTION_ANSWER',
                  order: 1,
                  config: { question: 'Write an email to your landlord.', marks: 10 },
                },
              ],
            },
          },
        ],
      } as any,
      'admin-1',
    );
    expect(prisma.mockTest.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          sections: {
            create: [
              expect.objectContaining({
                skill: 'WRITING',
                content: expect.objectContaining({
                  questions: [
                    expect.objectContaining({
                      id: 'w1',
                      config: expect.objectContaining({
                        question: 'Write an email to your landlord.',
                        marks: 10,
                      }),
                    }),
                  ],
                }),
              }),
            ],
          },
        }),
      }),
    );
  });

  it('refuses to publish until all four skills are present', async () => {
    const prisma = {
      mockTest: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'mock-3',
          status: 'DRAFT',
          sections: [{ skill: 'READING' }],
        }),
        update: jest.fn(),
      },
    };
    const service = new MockTestService(prisma as any, {} as any, { grade: jest.fn(), transcribe: jest.fn() } as any);
    await expect(service.publish('mock-3')).rejects.toThrow(
      'Add a listening, writing, speaking section before publishing',
    );
    expect(prisma.mockTest.update).not.toHaveBeenCalled();
  });

  it('groups section results into the three ESOL awards', () => {
    const awards = buildAwards(
      [
        { sectionId: 'r', skill: 'READING', title: 'Reading', marks: 10, earned: 8, percentage: 80 },
        { sectionId: 'w', skill: 'WRITING', title: 'Writing', marks: 20, earned: 10, percentage: 50 },
        { sectionId: 'l', skill: 'LISTENING', title: 'Listening', marks: 5, earned: 4, percentage: 80 },
        { sectionId: 's', skill: 'SPEAKING', title: 'Speaking', marks: 15, earned: 9, percentage: 60 },
      ],
      60,
    );
    expect(awards).toEqual([
      { award: 'READING', marks: 10, earned: 8, percentage: 80, passed: true },
      { award: 'WRITING', marks: 20, earned: 10, percentage: 50, passed: false },
      { award: 'SPEAKING_LISTENING', marks: 20, earned: 13, percentage: 65, passed: true },
    ]);
  });

  it('only includes awards whose skills exist', () => {
    const awards = buildAwards(
      [{ sectionId: 'r', skill: 'READING', title: 'Reading', marks: 10, earned: 6, percentage: 60 }],
      60,
    );
    expect(awards).toEqual([
      { award: 'READING', marks: 10, earned: 6, percentage: 60, passed: true },
    ]);
  });

  it('refuses to replace sections once students have attempts, so their answers survive', async () => {
    const prisma = {
      mockTest: {
        findUnique: jest.fn().mockResolvedValue({ id: 'mock-4', status: 'DRAFT', sections: [] }),
      },
      mockTestAttempt: { count: jest.fn().mockResolvedValue(3) },
      $transaction: jest.fn(),
    };
    const service = new MockTestService(prisma as any, {} as any, { grade: jest.fn(), transcribe: jest.fn() } as any);
    await expect(service.update('mock-4', { sections: draft.sections } as any)).rejects.toThrow(
      'Students have already taken this mock test',
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('grades an attempt only once when a second submit arrives during grading', async () => {
    const attempt = {
      id: 'att-1',
      studentId: 'stu-1',
      status: 'IN_PROGRESS',
      completedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      mockTest: {
        id: 'mock-5',
        passMark: 60,
        sections: [
          {
            id: 'sec-w',
            skill: 'WRITING',
            title: 'Writing',
            content: { questions: [{ id: 'q1', type: 'QUESTION_ANSWER', config: { marks: 4, keywords: ['family'] } }] },
          },
        ],
      },
      responses: [{ id: 'r1', slotKey: 'q:q1', answerData: { text: 'I live with my family.' } }],
    };
    const prisma = {
      mockTestAttempt: {
        findUnique: jest.fn().mockResolvedValue(attempt),
        findUniqueOrThrow: jest.fn().mockResolvedValue(attempt),
        // First submit wins the claim; the second sees it taken.
        updateMany: jest.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 }),
        update: jest.fn(),
      },
      mockTestResponse: { update: jest.fn() },
    };
    const grading = {
      grade: jest.fn().mockResolvedValue({ score: 100, feedback: '', criteria: [] }),
      gradeWriting: jest.fn().mockResolvedValue({
        score: 100,
        feedback: '',
        detail: { version: 2, level: 'ENTRY2', criteria: [], mistakes: [], safeguarding: false },
      }),
      transcribe: jest.fn(),
    };
    const service = new MockTestService(prisma as any, {} as any, grading as any);

    await Promise.all([service.submit('att-1', 'stu-1'), service.submit('att-1', 'stu-1')]);

    expect(grading.gradeWriting).toHaveBeenCalledTimes(1);
    expect(prisma.mockTestAttempt.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'COMPLETED', score: 4, percentage: 100, isPassed: true }),
      }),
    );
  });
});

describe('mockMedia', () => {
  const base = 'https://res.cloudinary.com/demo';
  it('finds only files the mock builder uploaded, anywhere in the content', () => {
    const found = mockMedia([
      {
        audioUrl: `${base}/video/upload/v17/generated_speech/mock-abc123.mp3`,
        context: { imageUrl: `${base}/image/upload/v17/mock_test_images/pic_9.png` },
        questions: [
          { config: { audioUrl: `${base}/video/upload/v17/generated_speech/3f2a-bf_emma-rev.mp3` } }, // shared TTS cache
          { config: { sourceImage: 'https://example.com/generated_speech/mock-x.mp3' } }, // not Cloudinary
        ],
      },
    ]);
    expect([...found.values()]).toEqual([
      { publicId: 'generated_speech/mock-abc123', type: 'video' },
      { publicId: 'mock_test_images/pic_9', type: 'image' },
    ]);
  });
});

describe('listening builder fields', () => {
  it('saves the script, voices, style and speed, dropping bad values', async () => {
    const prisma = {
      task: { findMany: jest.fn().mockResolvedValue([]) },
      mockTest: {
        create: jest.fn().mockResolvedValue({ id: 'mock-3' }),
        findUnique: jest.fn().mockResolvedValue({ id: 'mock-3', status: 'DRAFT', sections: [] }),
      },
    };
    const service = new MockTestService(prisma as any, {} as any, { grade: jest.fn(), transcribe: jest.fn() } as any);
    await service.create(
      {
        title: 'Listening',
        entryType: 'ENTRY1',
        durationMinutes: 20,
        sections: [
          {
            skill: 'LISTENING',
            title: 'Listening — Task 1',
            content: {
              mode: 'INLINE',
              audioScript: 'Man: Hello.\nWoman: Hi.',
              speakerVoices: { Man: 'bm_george', Woman: 'bf_emma', Robot: 'not-a-voice' },
              speechStyle: 'shouty',
              speechSpeed: 0.9,
              questions: [{ id: 'q1', type: 'MCQ', order: 1, config: { question: 'Who?', options: ['A', 'B'], correctIndex: 0 } }],
            },
          },
        ],
      } as any,
      'admin-1',
    );
    const content = prisma.mockTest.create.mock.calls[0][0].data.sections.create[0].content;
    expect(content).toMatchObject({
      audioScript: 'Man: Hello.\nWoman: Hi.',
      speakerVoices: { Man: 'bm_george', Woman: 'bf_emma' },
      speechSpeed: 0.9,
    });
    expect(content.speakerVoices.Robot).toBeUndefined();
    expect(content.speechStyle).toBeUndefined();
  });
});

describe('previewResult', () => {
  it('marks keyed answers, leaves writing out of the score and touches no database', () => {
    const prisma = new Proxy({}, { get: () => { throw new Error('no database in preview'); } });
    const service = new MockTestService(prisma as any, {} as any, {} as any);
    const result = service.previewResult({
      title: 'Demo',
      passMark: 60,
      sections: [
        { id: 'r', skill: 'READING', title: 'Reading', questions: [
          { id: 'q1', type: 'MCQ', config: { options: ['A', 'B'], correctIndex: 1, marks: 2 } },
          { id: 'q2', type: 'QUESTION_ANSWER', config: { answer: 'Maria' } },
          { id: 'i', type: 'INSTRUCTION', config: {} },
        ] },
        { id: 'w', skill: 'WRITING', title: 'Writing', questions: [
          { id: 'q3', type: 'QUESTION_ANSWER', config: { marks: 10 } },
        ] },
      ],
      answers: { q1: 'B', q2: 'Ali', q3: { text: 'Hello Sam' } },
    });
    expect(result.score).toBe(2);
    expect(result.percentage).toBe(67);
    expect(result.isPassed).toBe(true);
    expect(result.sectionResults).toHaveLength(1);
    expect(result.awards.map((award) => award.award)).toEqual(['READING']);
    expect(result.mockTest.sections[1].questions[0].response).toEqual({ answerData: { text: 'Hello Sam' }, isCorrect: null });
  });
});

describe('speaking marking', () => {
  const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.alloc(40)]);
  const attempt = {
    id: 'att-1',
    studentId: 'stu-1',
    status: 'IN_PROGRESS',
    completedAt: null,
    expiresAt: new Date(Date.now() + 60_000),
    mockTest: {
      entryType: 'ENTRY1',
      sections: [{ id: 's1', skill: 'SPEAKING', title: 'Speaking', content: { mode: 'INLINE', questions: [{ id: 'q1', type: 'QUESTION_ANSWER', config: { question: 'What is your name?', marks: 5 } }] } }],
    },
  };
  const setup = (gradeSpeaking: jest.Mock) => {
    const prisma = {
      mockTestAttempt: { findUnique: jest.fn().mockResolvedValue(attempt) },
      mockTestResponse: { upsert: jest.fn() },
    };
    const upload = { uploadGeneratedAudio: jest.fn() };
    return { prisma, upload, service: new MockTestService(prisma as any, upload as any, { gradeSpeaking } as any) };
  };

  it('sends the recording straight to Gemini and stores only the mark and transcript', async () => {
    const gradeSpeaking = jest.fn().mockResolvedValue({ score: 80, feedback: 'Clear.', criteria: [], transcript: 'my name is Ali' });
    const { prisma, upload, service } = setup(gradeSpeaking);

    await expect(service.saveSpeakingAudio('att-1', 'stu-1', 's1', { buffer: wav, mimetype: 'audio/wav' } as any, 'q1')).resolves.toEqual({ saved: true });

    expect(gradeSpeaking).toHaveBeenCalledWith(expect.objectContaining({ audio: wav, mimeType: 'audio/wav', maxMarks: 5, level: 'ENTRY1', prompt: 'What is your name?' }));
    const saved = prisma.mockTestResponse.upsert.mock.calls[0][0];
    expect(saved.update).toMatchObject({ aiScore: 80, transcript: 'my name is Ali', isCorrect: true });
    expect(JSON.stringify(saved)).not.toContain('audioUrl');
    expect(Object.values(upload).every((fn) => fn.mock.calls.length === 0)).toBe(true);
  });

  it('asks the learner to record again when every try fails, and saves nothing', async () => {
    const { prisma, service } = setup(jest.fn().mockResolvedValue(null));
    await expect(service.saveSpeakingAudio('att-1', 'stu-1', 's1', { buffer: wav, mimetype: 'audio/wav' } as any, 'q1')).rejects.toThrow('record your answer again');
    expect(prisma.mockTestResponse.upsert).not.toHaveBeenCalled();
  });

  it('rejects a file that is not really WAV', async () => {
    const gradeSpeaking = jest.fn();
    const { service } = setup(gradeSpeaking);
    await expect(service.saveSpeakingAudio('att-1', 'stu-1', 's1', { buffer: Buffer.from('not audio at all, just some text bytes here....'), mimetype: 'audio/wav' } as any, 'q1')).rejects.toThrow('WAV');
    expect(gradeSpeaking).not.toHaveBeenCalled();
  });
});
