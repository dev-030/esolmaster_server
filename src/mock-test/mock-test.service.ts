import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from 'src/database/prisma.service';
import { gapResults, judgeAnswer } from 'src/attempt/judge/judge.engine';
import { sanitizeQuestion } from 'src/attempt/sanitize/sanitize-question';
import { UploadService } from 'src/upload/upload.service';
import { MockGradingService } from './mock-grading.service';
import { proofreadResults } from './proofread';
import {
  CreateMockTestDto,
  MockTestSectionDto,
  PreviewMockResultDto,
  SaveMockTestAnswerDto,
  UpdateMockTestDto,
} from './dto/mock-test.dto';

const SKILL_ORDER = ['LISTENING', 'READING', 'WRITING', 'SPEAKING'] as const;
const AUTO_SKILLS = ['LISTENING', 'READING'] as const;

const OBJECTIVE_TYPES = [
  'MCQ',
  'TRUE_FALSE',
  'GAP_FILL',
  'MATCHING',
  'ORDERING',
  'WORD_BOX_MATCH',
];

export type MockSectionResult = {
  sectionId: string;
  skill: string;
  title: string;
  marks: number;
  earned: number;
  percentage: number;
};

export type MockAward = {
  award: 'READING' | 'WRITING' | 'SPEAKING_LISTENING';
  marks: number;
  earned: number;
  percentage: number;
  passed: boolean;
};

const AWARD_ORDER = ['READING', 'WRITING', 'SPEAKING_LISTENING'] as const;

export function buildAwards(
  sectionResults: MockSectionResult[],
  passMark = 60,
): MockAward[] {
  const groups = new Map<string, { marks: number; earned: number }>();
  for (const result of sectionResults) {
    const award =
      result.skill === 'LISTENING' || result.skill === 'SPEAKING'
        ? 'SPEAKING_LISTENING'
        : result.skill;
    const current = groups.get(award) ?? { marks: 0, earned: 0 };
    current.marks += result.marks;
    current.earned += result.earned;
    groups.set(award, current);
  }

  return AWARD_ORDER.filter((award) => groups.has(award)).map((award) => {
    const group = groups.get(award)!;
    const percentage =
      group.marks > 0 ? Math.round((group.earned / group.marks) * 100) : 0;
    return {
      award,
      marks: group.marks,
      earned: group.earned,
      percentage,
      passed: percentage >= (passMark ?? 60),
    };
  });
}


const SECTION_INCLUDE = {
  sections: {
    orderBy: { order: 'asc' as const },
    include: {
      task: {
        include: {
          readingContent: true,
          questions: {
            orderBy: { order: 'asc' as const },
            include: { criterion: true },
          },
        },
      },
    },
  },
};

const ATTEMPT_INCLUDE = {
  mockTest: {
    include: SECTION_INCLUDE,
  },
  responses: true,
};

/** Listening fields only the builder uses; never sent to learners. */
export const BUILDER_ONLY_KEYS = ['audioScript', 'speakerVoices', 'speechStyle', 'speechSpeed'] as const;

type MediaRef = { publicId: string; type: 'image' | 'video' };

/**
 * Cloudinary files the mock builder uploaded itself (save-time audio and reading pictures),
 * found anywhere in section content. Shared TTS-cache audio is never included.
 */
export const mockMedia = (value: unknown, found = new Map<string, MediaRef>()) => {
  if (typeof value === 'string') {
    const match = value.match(
      /^https:\/\/res\.cloudinary\.com\/[^/]+\/(image|video)\/upload\/(?:v\d+\/)?((?:generated_speech\/mock-|mock_test_images\/)[\w-]+)\.\w+$/,
    );
    if (match) found.set(value, { publicId: match[2], type: match[1] as MediaRef['type'] });
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) mockMedia(item, found);
  }
  return found;
};

@Injectable()
export class MockTestService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly uploadService: UploadService,
    private readonly grading: MockGradingService,
  ) {}

  /** Reading-text pictures for the builder; returns the Cloudinary address to store in the section. */
  async uploadImage(file: Express.Multer.File) {
    return { url: await this.uploadService.uploadSingleImage(file, 'mock_test_images') };
  }

  /** Generated WAV, uploaded when the mock is saved; Cloudinary stores it as a small MP3. */
  async uploadAudio(file: Express.Multer.File) {
    if (file.buffer.length < 44 || file.buffer.toString('ascii', 0, 4) !== 'RIFF') {
      throw new BadRequestException('Only generated WAV audio can be uploaded');
    }
    // Same audio → same id, so saving twice doesn't make duplicates.
    const publicId = `mock-${createHash('sha256').update(file.buffer).digest('hex').slice(0, 32)}`;
    const { secureUrl } = await this.uploadService.uploadGeneratedAudio(file.buffer, publicId);
    return { url: secureUrl };
  }

  list() {
    return this.prisma.mockTest.findMany({
      include: {
        sections: {
          orderBy: { order: 'asc' },
          include: {
            task: {
              select: {
                id: true,
                title: true,
                type: true,
                status: true,
                _count: { select: { questions: true } },
              },
            },
          },
        },
      },
      orderBy: { updatedAt: 'desc' },
    });
  }

  private readonly logger = new Logger(MockTestService.name);

  async get(id: string) {
    const mock = await this.prisma.mockTest.findUnique({
      where: { id },
      include: {
        sections: {
          orderBy: { order: 'asc' },
          include: {
            task: {
              select: {
                id: true,
                title: true,
                type: true,
                status: true,
                _count: { select: { questions: true } },
              },
            },
          },
        },
      },
    });
    if (!mock) throw new NotFoundException('Mock test not found');
    return mock;
  }

  async activities(skill?: string) {
    const where: Record<string, unknown> = {
      status: 'APPROVED',
      type: skill ? (skill as never) : { in: [...AUTO_SKILLS] },
    };
    if (skill && !SKILL_ORDER.includes(skill as never)) {
      throw new BadRequestException('Unknown skill');
    }
    if (!skill) where.type = { in: [...AUTO_SKILLS] };

    return this.prisma.task.findMany({
      where,
      select: {
        id: true,
        title: true,
        type: true,
        _count: { select: { questions: true } },
      },
      orderBy: { updatedAt: 'desc' },
      take: 500,
    });
  }

  private async validateSections(sections: MockTestSectionDto[]) {
    if (!sections?.length) {
      throw new BadRequestException('Add at least one section');
    }

    const taskIds = sections
      .filter((section) => this.isTaskSection(section.skill))
      .map((section) => section.taskId)
      .filter((id): id is string => Boolean(id));

    const tasks = taskIds.length
      ? await this.prisma.task.findMany({
          where: { id: { in: taskIds } },
          select: {
            id: true,
            type: true,
            status: true,
            _count: { select: { questions: true } },
          },
        })
      : [];
    const byId = new Map(tasks.map((task) => [task.id, task]));

    return sections.map((section, index) => {
      const title = section.title?.trim();
      if (!title) throw new BadRequestException('Every section needs a title');

      if (this.isTaskSection(section.skill)) {
        if (section.taskId) {
          const task = byId.get(section.taskId);
          if (!task || task.status !== 'APPROVED' || task.type !== section.skill) {
            throw new BadRequestException(
              `Choose an approved ${section.skill.toLowerCase()} activity`,
            );
          }
          if (task._count.questions === 0) {
            throw new BadRequestException(
              `The chosen ${section.skill.toLowerCase()} activity has no questions`,
            );
          }
          return {
            skill: section.skill,
            order: index,
            title,
            instructions: section.instructions?.trim() || null,
            timeLimit: section.timeLimit ?? null,
            marks: section.marks ?? task._count.questions ?? 1,
            taskId: section.taskId,
            content: (section.content ?? undefined) as any,
          };
        }

        const content = (section.content ?? {}) as Record<string, any>;
        const questions = Array.isArray(content.questions) ? content.questions : [];
        if (!questions.length) {
          throw new BadRequestException(
            `Add at least one question to the ${section.skill.toLowerCase()} section`,
          );
        }
        return {
          skill: section.skill,
          order: index,
          title,
          instructions: section.instructions?.trim() || null,
          timeLimit: section.timeLimit ?? null,
          marks: section.marks ?? null,
          taskId: null,
          content: {
            mode: 'INLINE',
            context: content.context ?? undefined,
            audioUrl: content.audioUrl ?? undefined,
            ...this.listeningRules(section.skill, content),
            questions,
          } as any,
        };
      }

      const content = (section.content ?? {}) as Record<string, any>;
      const questions = Array.isArray(content.questions) ? content.questions : [];
      if (!questions.length) {
        throw new BadRequestException(
          `Add at least one question to the ${section.skill.toLowerCase()} section`,
        );
      }

      return {
        skill: section.skill,
        order: index,
        title,
        instructions: section.instructions?.trim() || null,
        timeLimit: section.timeLimit ?? null,
        marks: section.marks ?? null,
        taskId: null,
        content: {
          mode: 'INLINE',
          context: content.context ?? undefined,
          audioUrl: content.audioUrl ?? undefined,
          ...this.listeningRules(section.skill, content),
          questions,
        } as any,
      };
    });
  }

  // How many times the recording plays and how long learners read first (ESOL papers: 2-3 plays, 30s).
  private listeningRules(skill: string, content: Record<string, any>) {
    if (skill !== 'LISTENING') return {};
    const whole = (value: unknown, min: number, max: number) => {
      const number = Number(value);
      return Number.isInteger(number) && number >= min && number <= max ? number : undefined;
    };
    // Builder-only fields (script, voices, style, speed), kept so the admin can regenerate later.
    const voices =
      content.speakerVoices && typeof content.speakerVoices === 'object' && !Array.isArray(content.speakerVoices)
        ? Object.fromEntries(
            Object.entries(content.speakerVoices)
              .filter(([name, voice]) => typeof voice === 'string' && name.length <= 40 && /^[abgu][fm]_[a-z]+$/.test(voice))
              .slice(0, 20),
          )
        : undefined;
    const speed = Number(content.speechSpeed);
    return {
      plays: whole(content.plays, 1, 5),
      readSeconds: whole(content.readSeconds, 0, 180),
      audioScript: typeof content.audioScript === 'string' && content.audioScript.trim() ? content.audioScript.slice(0, 5000) : undefined,
      speakerVoices: voices && Object.keys(voices).length ? voices : undefined,
      speechStyle: ['calm', 'normal', 'lively'].includes(content.speechStyle) ? content.speechStyle : undefined,
      speechSpeed: Number.isFinite(speed) && speed >= 0.7 && speed <= 1.3 ? speed : undefined,
    };
  }

  private isTaskSection(skill: string) {
    return skill === 'READING' || skill === 'LISTENING';
  }

  async create(dto: CreateMockTestDto, adminId: string) {
    const title = dto.title.trim();
    if (!title) throw new BadRequestException('Enter a mock test title');
    const sections = await this.validateSections(dto.sections);

    const mock = await this.prisma.mockTest.create({
      data: {
        title,
        description: dto.description?.trim() || null,
        entryType: dto.entryType,
        awardingBody: dto.awardingBody ?? null,
        durationMinutes: dto.durationMinutes,
        passMark: dto.passMark ?? null,
        createdById: adminId,
        sections: { create: sections },
      },
      select: { id: true },
    });
    return this.get(mock.id);
  }

  async update(id: string, dto: UpdateMockTestDto) {
    const existing = await this.get(id);
    const oldMedia = mockMedia(existing.sections.map((section) => section.content));
    if (existing.status !== 'DRAFT') {
      throw new BadRequestException('Restore this mock test to draft before editing');
    }
    const title = dto.title?.trim();
    if (dto.title !== undefined && !title) {
      throw new BadRequestException('Enter a mock test title');
    }
    // Replacing sections cascades to every student's responses, so lock them once anyone has started.
    if (dto.sections !== undefined) {
      const attempts = await this.prisma.mockTestAttempt.count({ where: { mockTestId: id } });
      if (attempts > 0) {
        throw new BadRequestException(
          'Students have already taken this mock test, so its sections can no longer be changed. Create a new mock test instead.',
        );
      }
    }
    const sections =
      dto.sections === undefined ? undefined : await this.validateSections(dto.sections);

    await this.prisma.$transaction(async (tx) => {
      await tx.mockTest.update({
        where: { id },
        data: {
          ...(title !== undefined ? { title } : {}),
          ...(dto.description !== undefined
            ? { description: dto.description.trim() || null }
            : {}),
          ...(dto.entryType !== undefined ? { entryType: dto.entryType } : {}),
          ...(dto.awardingBody !== undefined
            ? { awardingBody: dto.awardingBody ?? null }
            : {}),
          ...(dto.durationMinutes !== undefined
            ? { durationMinutes: dto.durationMinutes }
            : {}),
          ...(dto.passMark !== undefined ? { passMark: dto.passMark ?? null } : {}),
          ...(sections !== undefined
            ? { sections: { deleteMany: {}, create: sections } }
            : {}),
        },
      });
    });
    const saved = await this.get(id);
    if (sections !== undefined) {
      await this.deleteReplacedMedia(oldMedia, mockMedia(saved.sections.map((section) => section.content)));
    }
    return saved;
  }

  /** Deletes recordings/pictures this save stopped using, unless another section still uses them. */
  private async deleteReplacedMedia(before: Map<string, MediaRef>, after: Map<string, MediaRef>) {
    for (const [url, media] of before) {
      if (after.has(url)) continue;
      try {
        const [{ n }] = await this.prisma.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM "MockTestSection" WHERE content::text LIKE ${`%${url}%`}`;
        if (n === 0) await this.uploadService.deleteFile(media.publicId, media.type);
      } catch (error) {
        // The save already worked; a file left behind only costs storage.
        this.logger.warn(`Could not delete replaced file ${media.publicId}: ${error instanceof Error ? error.message : error}`);
      }
    }
  }

  async publish(id: string) {
    const mock = await this.get(id);
    if (mock.status === 'ARCHIVED') {
      throw new BadRequestException('Restore this mock test before publishing');
    }
    const skills = new Set(mock.sections.map((section) => section.skill));
    const missing = SKILL_ORDER.filter((skill) => !skills.has(skill));
    if (missing.length) {
      throw new BadRequestException(
        `Add a ${missing.map((skill) => skill.toLowerCase()).join(', ')} section before publishing`,
      );
    }
    await this.prisma.mockTest.update({
      where: { id },
      data: { status: 'PUBLISHED' },
    });
    return this.get(id);
  }

  private async assertNoAttempts(id: string, action: string) {
    const attempts = await this.prisma.mockTestAttempt.count({ where: { mockTestId: id } });
    if (attempts > 0) {
      throw new BadRequestException(
        `Students have already taken this mock test, so it can't be ${action}. Archive it instead (their results are kept), or create a new mock test.`,
      );
    }
  }

  /** Published → draft so it can be edited, only while no student has started it. */
  async unpublish(id: string) {
    const mock = await this.get(id);
    if (mock.status !== 'PUBLISHED') throw new BadRequestException('Only a published mock test can be moved back to draft');
    await this.assertNoAttempts(id, 'edited');
    await this.prisma.mockTest.update({ where: { id }, data: { status: 'DRAFT' } });
    return this.get(id);
  }

  /** Deletes a draft or archived mock no student has started, plus its own Cloudinary files. */
  async remove(id: string) {
    const mock = await this.get(id);
    if (mock.status === 'PUBLISHED') throw new BadRequestException('Archive this mock test before deleting it');
    await this.assertNoAttempts(id, 'deleted');
    const media = mockMedia(mock.sections.map((section) => section.content));
    await this.prisma.mockTest.delete({ where: { id } });
    await this.deleteReplacedMedia(media, new Map());
    return { id };
  }

  async setArchived(id: string, archived: boolean) {
    await this.get(id);
    await this.prisma.mockTest.update({
      where: { id },
      data: { status: archived ? 'ARCHIVED' : 'DRAFT' },
    });
    return this.get(id);
  }

  published() {
    return this.prisma.mockTest.findMany({
      where: { status: 'PUBLISHED' },
      select: {
        id: true,
        title: true,
        description: true,
        entryType: true,
        awardingBody: true,
        durationMinutes: true,
        passMark: true,
        sections: { select: { skill: true, order: true } },
      },
      orderBy: { updatedAt: 'desc' },
    });
  }

  async startAttempt(mockTestId: string, studentId: string) {
    const mock = await this.prisma.mockTest.findUnique({
      where: { id: mockTestId },
      include: SECTION_INCLUDE,
    });
    if (!mock || mock.status !== 'PUBLISHED') {
      throw new NotFoundException('This mock test is not available');
    }
    if (!mock.sections.length) {
      throw new BadRequestException('This mock test has no sections yet');
    }

    const existing = await this.prisma.mockTestAttempt.findUnique({
      where: { studentId_mockTestId: { studentId, mockTestId } },
    });

    if (existing) {
      if (existing.status === 'COMPLETED') {
        return this.getAttempt(existing.id, { sub: studentId, role: 'student' });
      }
      if (existing.expiresAt <= new Date()) {
        return this.finalize(existing.id);
      }
      return this.getAttempt(existing.id, { sub: studentId, role: 'student' });
    }

    const attempt = await this.prisma.mockTestAttempt.create({
      data: {
        mockTestId,
        studentId,
        expiresAt: new Date(Date.now() + mock.durationMinutes * 60_000),
      },
    });
    return this.getAttempt(attempt.id, { sub: studentId, role: 'student' });
  }

  async getAttempt(attemptId: string, user: { sub: string; role: string }) {
    let attempt = await this.prisma.mockTestAttempt.findUnique({
      where: { id: attemptId },
      include: ATTEMPT_INCLUDE,
    });
    if (!attempt) throw new NotFoundException('Attempt not found');

    if (user.role === 'student' && attempt.studentId !== user.sub) {
      throw new ForbiddenException();
    }
    if (user.role === 'teacher' && attempt.studentId !== user.sub) {
      // Teachers can inspect any attempt through the admin results view.
    }

    // completedAt set while IN_PROGRESS means grading is already running.
    if (attempt.status === 'IN_PROGRESS' && !attempt.completedAt && attempt.expiresAt <= new Date()) {
      await this.finalize(attempt.id);
      attempt = await this.prisma.mockTestAttempt.findUniqueOrThrow({
        where: { id: attemptId },
        include: ATTEMPT_INCLUDE,
      });
    }

    return this.buildAttemptPayload(attempt, user.role);
  }

  private sectionQuestions(section: any): any[] {
    if (section.task?.questions?.length) return section.task.questions;
    const content = (section.content ?? {}) as any;
    if (Array.isArray(content.questions)) {
      return content.questions.map((question: any) => ({
        id: question.id,
        type: question.type,
        order: question.order ?? 0,
        config: question.config ?? {},
      }));
    }
    return [];
  }

  private buildAttemptPayload(attempt: any, role: string) {
    const responses = new Map(
      attempt.responses.map((response: any) => [response.slotKey, response]),
    );

    // Speaking is marked as it is recorded; learners see no marks until they submit.
    const visible = (response: any) =>
      !response
        ? null
        : attempt.status === 'COMPLETED'
          ? response
          : { ...response, aiScore: null, aiFeedback: null, aiCriteria: null, transcript: null, isCorrect: null };

    const sections = attempt.mockTest.sections.map((section: any) => {
      const task = section.task;
      const content = (section.content ?? {}) as any;
      const inlineQuestions = Array.isArray(content.questions)
        ? content.questions
        : [];

      const sourceQuestions = this.sectionQuestions(section);
      const questions = sourceQuestions.map((question: any) => ({
        ...sanitizeQuestion({
          ...question,
          config: {
            ...(question.config ?? {}),
            marks: question.config?.marks ?? question.marks ?? 1,
          },
        }),
        response: visible(responses.get(`q:${question.id}`)),
      }));

      let readingContent = task?.readingContent ?? null;
      if (readingContent && section.skill === 'LISTENING') {
        readingContent = this.sanitizeListeningContent(readingContent);
      }

      const safeContent = content ? { ...content } : null;
      if (safeContent) {
        delete safeContent.rubric;
        delete safeContent.modelAnswer;
        delete safeContent.answer;
        delete safeContent.keywords;
        delete safeContent.questions;
        // The listening script would give the answers away.
        for (const key of BUILDER_ONLY_KEYS) delete safeContent[key];
      }

      const context = content?.context ?? null;
      const audioUrl = section.skill === 'LISTENING' ? content?.audioUrl ?? null : null;

      return {
        id: section.id,
        skill: section.skill,
        order: section.order,
        title: section.title,
        instructions: section.instructions,
        timeLimit: section.timeLimit,
        marks: section.marks,
        task: task
          ? {
              id: task.id,
              title: task.title,
              type: task.type,
              readingContent,
            }
          : null,
        content: safeContent,
        questions,
        context,
        audioUrl,
        response: visible(responses.get(`s:${section.id}`)),
      };
    });

    const remainingSeconds =
      attempt.status === 'COMPLETED'
        ? 0
        : Math.max(0, Math.ceil((new Date(attempt.expiresAt).getTime() - Date.now()) / 1000));

    const sectionResults: MockSectionResult[] = [];
    if (attempt.status === 'COMPLETED') {
      for (const sourceSection of attempt.mockTest.sections as any[]) {
        let marks = 0;
        let earned = 0;
        for (const question of this.sectionQuestions(sourceSection)) {
          if (question.type === 'INSTRUCTION') continue;
          marks +=
            typeof question.config?.marks === 'number'
              ? question.config.marks
              : 1;
          const response = responses.get(`q:${question.id}`);
          earned += this.earnedMarks(sourceSection, question, response);
        }
        sectionResults.push({
          sectionId: sourceSection.id,
          skill: sourceSection.skill,
          title: sourceSection.title,
          marks,
          earned,
          percentage: marks > 0 ? Math.round((earned / marks) * 100) : 0,
        });
      }
    }
    const awards =
      attempt.status === 'COMPLETED'
        ? buildAwards(sectionResults, attempt.mockTest.passMark ?? 60)
        : [];

    return {
      id: attempt.id,
      status: attempt.status,
      score: attempt.score,
      percentage: attempt.percentage,
      isPassed: attempt.isPassed,
      startedAt: attempt.startedAt,
      completedAt: attempt.completedAt,
      expiresAt: attempt.expiresAt,
      remainingSeconds,
      sectionResults,
      awards,
      mockTest: {
        id: attempt.mockTest.id,
        title: attempt.mockTest.title,
        description: attempt.mockTest.description,
        entryType: attempt.mockTest.entryType,
        awardingBody: attempt.mockTest.awardingBody,
        durationMinutes: attempt.mockTest.durationMinutes,
        passMark: attempt.mockTest.passMark,
        sections,
      },
      role,
    };
  }

  private sanitizeListeningContent(readingContent: any) {
    try {
      const content = JSON.parse(readingContent.content);
      if (!content || typeof content !== 'object' || Array.isArray(content)) {
        throw new Error('Invalid listening content');
      }
      return {
        ...readingContent,
        content: JSON.stringify({
          ...content,
          sections: Array.isArray(content.sections)
            ? content.sections.map((section: any) => {
                const safe = { ...section };
                delete safe.content;
                return safe;
              })
            : [],
        }),
      };
    } catch {
      return { ...readingContent, content: '{"sections":[]}' };
    }
  }

  async saveAnswer(
    attemptId: string,
    studentId: string,
    dto: SaveMockTestAnswerDto,
  ) {
    const attempt = await this.prisma.mockTestAttempt.findUnique({
      where: { id: attemptId },
      include: {
        mockTest: { include: SECTION_INCLUDE },
        responses: true,
      },
    });
    if (!attempt || attempt.studentId !== studentId) throw new ForbiddenException();
    if (attempt.status === 'COMPLETED' || attempt.completedAt) {
      throw new BadRequestException('This mock test has already been submitted');
    }
    if (attempt.expiresAt <= new Date()) {
      await this.finalize(attemptId);
      throw new BadRequestException('Time is up for this mock test');
    }

    const section = attempt.mockTest.sections.find(
      (item: any) => item.id === dto.sectionId,
    );
    if (!section) throw new BadRequestException('Unknown section');

    if (
      (section.skill === 'WRITING' || section.skill === 'SPEAKING') &&
      this.sectionQuestions(section).length === 0
    ) {
      const slotKey = `s:${section.id}`;
      const existing = attempt.responses.find((response: any) => response.slotKey === slotKey);
      const answerData =
        section.skill === 'WRITING'
          ? { text: String((dto.answerData as any)?.text ?? '') }
          : { ...(existing?.answerData as object), ...(dto.answerData as object) };

      await this.prisma.mockTestResponse.upsert({
        where: { attemptId_slotKey: { attemptId, slotKey } },
        update: { answerData, answeredAt: new Date() },
        create: {
          attemptId,
          sectionId: section.id,
          slotKey,
          answerData,
          isCorrect: null,
        },
      });
      return { saved: true };
    }

    if (!dto.questionId) {
      throw new BadRequestException('Choose a question to answer');
    }
    const question = this.sectionQuestions(section).find(
      (item: any) => item.id === dto.questionId,
    );
    if (!question) throw new BadRequestException('Unknown question for this section');

    const isCorrect = judgeAnswer(question.type, question.config, dto.answerData);
    const slotKey = `q:${question.id}`;
    const questionId = section.task ? question.id : null;
    await this.prisma.mockTestResponse.upsert({
      where: { attemptId_slotKey: { attemptId, slotKey } },
      update: { answerData: dto.answerData as any, isCorrect, answeredAt: new Date() },
      create: {
        attemptId,
        sectionId: section.id,
        slotKey,
        questionId,
        answerData: dto.answerData as any,
        isCorrect,
      },
    });

    return { saved: true };
  }

  async saveSpeakingAudio(
    attemptId: string,
    studentId: string,
    sectionId: string,
    file: Express.Multer.File,
    questionId?: string,
  ) {
    if (!file?.buffer?.length) throw new BadRequestException('Attach a recording');
    // The browser's label can't be trusted; check the bytes really are a WAV file.
    if (file.buffer.length < 44 || file.buffer.toString('ascii', 0, 4) !== 'RIFF' || file.buffer.toString('ascii', 8, 12) !== 'WAVE') {
      throw new BadRequestException('Recordings must be WAV audio');
    }
    const attempt = await this.prisma.mockTestAttempt.findUnique({
      where: { id: attemptId },
      include: { mockTest: { include: SECTION_INCLUDE } },
    });
    if (!attempt || attempt.studentId !== studentId) throw new ForbiddenException();
    if (attempt.status === 'COMPLETED' || attempt.completedAt) {
      throw new BadRequestException('This mock test has already been submitted');
    }
    if (attempt.expiresAt <= new Date()) {
      await this.finalize(attemptId);
      throw new BadRequestException('Time is up for this mock test');
    }
    const section = attempt.mockTest.sections.find(
      (item: any) => item.id === sectionId,
    );
    if (!section || section.skill !== 'SPEAKING') {
      throw new BadRequestException('Unknown speaking section');
    }
    if (questionId) {
      const belongs = this.sectionQuestions(section).some(
        (question: any) => question.id === questionId,
      );
      if (!belongs) throw new BadRequestException('Unknown question for this section');
    }

    // The recording goes straight to Gemini and is never stored; only the mark is kept.
    const question = questionId
      ? this.sectionQuestions(section).find((item: any) => item.id === questionId)
      : null;
    const marks = typeof question?.config?.marks === 'number' ? question.config.marks : 1;
    const marked = await this.grading.gradeSpeaking({
      prompt: question ? this.taskPrompt(section, question) : [section.title, section.instructions].filter(Boolean).join('\n\n'),
      audio: file.buffer,
      mimeType: 'audio/wav',
      maxMarks: marks,
      level: attempt.mockTest.entryType,
    });
    if (!marked) {
      throw new ServiceUnavailableException('We could not check your recording. Please record your answer again.');
    }

    const slotKey = questionId ? `q:${questionId}` : `s:${section.id}`;
    const result = {
      answerData: { recordedAt: new Date().toISOString() },
      aiScore: marked.score,
      aiFeedback: marked.feedback,
      aiCriteria: marked.criteria as any,
      transcript: marked.transcript || null,
      autoMarkedAt: new Date(),
      isCorrect: marked.score >= 60,
      answeredAt: new Date(),
    };
    await this.prisma.mockTestResponse.upsert({
      where: { attemptId_slotKey: { attemptId, slotKey } },
      update: result,
      create: { attemptId, sectionId: section.id, slotKey, ...result },
    });

    return { saved: true };
  }

  submit(attemptId: string, studentId: string) {
    return this.finalize(attemptId, studentId);
  }

  private async finalize(attemptId: string, studentId?: string) {
    const attempt = await this.prisma.mockTestAttempt.findUnique({
      where: { id: attemptId },
      include: {
        mockTest: { include: SECTION_INCLUDE },
        responses: true,
      },
    });
    if (!attempt) throw new NotFoundException('Attempt not found');
    if (studentId && attempt.studentId !== studentId) throw new ForbiddenException();
    if (attempt.status === 'COMPLETED') {
      return this.getAttempt(attemptId, { sub: attempt.studentId, role: 'student' });
    }

    // Claim the attempt so a double submit, or submit racing the timer, grades it only once.
    const claimed = await this.prisma.mockTestAttempt.updateMany({
      where: { id: attemptId, status: 'IN_PROGRESS', completedAt: null },
      data: { completedAt: new Date() },
    });
    if (claimed.count === 0) {
      return this.getAttempt(attemptId, { sub: attempt.studentId, role: 'student' });
    }

    try {
      return await this.grade(attempt);
    } catch (error) {
      // Release the claim so the student can submit again instead of being stuck mid-grading.
      await this.prisma.mockTestAttempt.update({
        where: { id: attemptId },
        data: { completedAt: null },
      });
      throw error;
    }
  }

  /** Marks a builder preview like a finished attempt, in the same shape, without saving or calling the AI. */
  previewResult(dto: PreviewMockResultDto) {
    const passMark = dto.passMark ?? 60;
    const sectionResults: MockSectionResult[] = [];
    const sections = dto.sections.map((section) => {
      let marks = 0;
      let earned = 0;
      const questions = section.questions.map((question: any) => {
        const answerData = dto.answers[question.id];
        if (question.type === 'INSTRUCTION') return { ...question, response: null };
        const keyed = this.usesAnswerKey(section, question);
        let response: any = null;
        if (answerData !== undefined) {
          response = { answerData, isCorrect: keyed ? judgeAnswer(question.type, question.config, answerData) : null };
          if (this.isProofread(question)) {
            const proof = proofreadResults(question.config?.corrections, String((answerData as any)?.text ?? ''));
            response.isCorrect = proof.total > 0 && proof.fixed === proof.total;
            response.aiScore = proof.total ? Math.round((proof.fixed / proof.total) * 100) : 0;
            response.aiFeedback = `You corrected ${proof.fixed} of ${proof.total} mistake${proof.total === 1 ? '' : 's'}.`;
          }
        }
        // Open answers need the AI, so a preview leaves them out of the score.
        if (keyed) {
          marks += typeof question.config?.marks === 'number' ? question.config.marks : 1;
          earned += this.earnedMarks(section, question, response);
        }
        return { ...question, response };
      });
      if (marks > 0) {
        sectionResults.push({
          sectionId: section.id,
          skill: section.skill,
          title: section.title,
          marks,
          earned,
          percentage: Math.round((earned / marks) * 100),
        });
      }
      return { id: section.id, skill: section.skill, title: section.title, questions, response: null };
    });
    const marks = sectionResults.reduce((total, result) => total + result.marks, 0);
    const score = sectionResults.reduce((total, result) => total + result.earned, 0);
    const percentage = marks > 0 ? Math.round((score / marks) * 100) : 0;
    return {
      id: 'preview',
      status: 'COMPLETED',
      score,
      percentage,
      isPassed: percentage >= passMark,
      sectionResults,
      awards: buildAwards(sectionResults, passMark),
      mockTest: { id: 'preview', title: dto.title, passMark, sections },
    };
  }

  private isProofread(question: any) {
    return (
      question.config?.taskType === 'proofread' &&
      typeof question.config?.corrections === 'string' &&
      question.config.corrections.trim().length > 0
    );
  }

  private usesAnswerKey(section: any, question: any) {
    return (
      this.isProofread(question) ||
      OBJECTIVE_TYPES.includes(question.type) ||
      (section.skill !== 'WRITING' &&
        section.skill !== 'SPEAKING' &&
        question.type === 'QUESTION_ANSWER')
    );
  }

  private earnedMarks(section: any, question: any, response: any): number {
    const marks =
      typeof question.config?.marks === 'number' ? question.config.marks : 1;
    if (!response) return 0;

    if (!this.usesAnswerKey(section, question)) {
      const aiScore =
        typeof response.aiScore === 'number' ? response.aiScore : 0;
      return Math.round((marks * aiScore) / 100);
    }

    if (this.isProofread(question)) {
      const text = String(
        (response.answerData as any)?.text ??
          (typeof response.answerData === 'string' ? response.answerData : ''),
      );
      const proof = proofreadResults(question.config?.corrections, text);
      if (!proof.total) return 0;
      return Math.round((marks * proof.fixed) / proof.total);
    }

    if (
      question.type === 'QUESTION_ANSWER' &&
      Array.isArray(question.config?.gapAnswers) &&
      question.config.gapAnswers.length > 1
    ) {
      const results = gapResults(question.config, response.answerData);
      if (!results.length) return 0;
      return Math.round(
        (marks * results.filter(Boolean).length) / results.length,
      );
    }

    return response.isCorrect ? marks : 0;
  }

  private async markProofread(question: any, response: any): Promise<void> {
    const text = String(
      (response.answerData as any)?.text ??
        (typeof response.answerData === 'string' ? response.answerData : ''),
    );
    const proof = proofreadResults(question.config?.corrections, text);
    const feedback = proof.total
      ? `You corrected ${proof.fixed} of ${proof.total} mistake${proof.total === 1 ? '' : 's'}.`
      : 'No corrections were set for this question.';
    const isCorrect = proof.total > 0 && proof.fixed === proof.total;
    const aiScore = proof.total
      ? Math.round((proof.fixed / proof.total) * 100)
      : 0;

    await this.prisma.mockTestResponse.update({
      where: { id: response.id },
      data: {
        isCorrect,
        aiScore,
        aiFeedback: feedback,
        aiCriteria: [] as any,
        autoMarkedAt: new Date(),
      },
    });

    response.isCorrect = isCorrect;
    response.aiScore = aiScore;
    response.aiFeedback = feedback;
    response.autoMarkedAt = new Date();
  }

  /** The question as the marker sees it: the question, task points and any source text or form. */
  private taskPrompt(section: any, question: any) {
    return [
      String(question.config?.question ?? question.content ?? section.title),
      question.config?.taskPoints
        ? `Task points:\n${question.config.taskPoints}`
        : '',
      question.config?.sourceText
        ? `The learner is replying to this text:\n${question.config.sourceText}`
        : '',
      question.config?.formFields
        ? `This is a form. Fields to fill in:\n${question.config.formFields}`
        : '',
      question.config?.taskType === 'list'
        ? `This is a list task: ${question.config?.listCount ?? 5} items were asked for.`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  private async markOpenAnswer(
    section: any,
    question: any,
    response: any,
    level?: string,
  ): Promise<void> {
    const content = (section.content ?? {}) as any;
    const marks =
      typeof question.config?.marks === 'number' ? question.config.marks : 1;
    const text = String(
      (response.answerData as any)?.text ??
        (typeof response.answerData === 'string' ? response.answerData : ''),
    ).trim();

    const rawKeywords = question.config?.keywords ?? content.keywords;
    const keywords = Array.isArray(rawKeywords)
      ? rawKeywords.map(String)
      : typeof rawKeywords === 'string'
        ? rawKeywords.split(',')
        : [];

    const prompt = this.taskPrompt(section, question);

    // Proofreading is objective and handled before this point. Writing goes to
    // the teacher's criteria; speaking is marked from the recording itself.
    if (section.skill === 'SPEAKING') {
      // Marked when it was recorded (saveSpeakingAudio); anything left unmarked scores 0.
      if (response.autoMarkedAt) return;
      const data = { aiScore: 0, aiFeedback: 'No recording was marked for this question.', aiCriteria: [] as any, autoMarkedAt: new Date(), isCorrect: false };
      await this.prisma.mockTestResponse.update({ where: { id: response.id }, data });
      Object.assign(response, data);
      return;
    }
    const marked = text
      ? await this.grading.gradeWriting({
          level: (level ?? 'ENTRY2') as any,
          prompt,
          responseText: text,
          maxMarks: marks,
          keywords,
          expectedAnswer: question.config?.answer
            ? String(question.config.answer)
            : undefined,
        })
      : {
          score: 0,
          feedback: 'No response was submitted for this question.',
          criteria: [],
        };

    const criteria =
      'detail' in marked ? marked.detail : marked.criteria;

    await this.prisma.mockTestResponse.update({
      where: { id: response.id },
      data: {
        aiScore: marked.score,
        aiFeedback: marked.feedback,
        aiCriteria: criteria as any,
        autoMarkedAt: new Date(),
        isCorrect: marked.score >= 60,
      },
    });

    // Keep the in-memory row in step so earnedMarks() sees the new score.
    response.aiScore = marked.score;
    response.aiFeedback = marked.feedback;
    response.aiCriteria = criteria as any;
    response.autoMarkedAt = new Date();
    response.isCorrect = marked.score >= 60;
  }

  private async grade(attempt: any) {
    const attemptId = attempt.id;

    // Mark the open writing/speaking answers first, so their aiScore is known.
    const openMarking: Promise<void>[] = [];
    for (const section of attempt.mockTest.sections as any[]) {
      for (const question of this.sectionQuestions(section)) {
        if (question.type === 'INSTRUCTION') continue;
        const response = attempt.responses.find(
          (item: any) => item.slotKey === `q:${question.id}`,
        );
        if (this.isProofread(question)) {
          if (response) openMarking.push(this.markProofread(question, response));
          continue;
        }
        if (this.usesAnswerKey(section, question)) continue;
        if (response) {
          openMarking.push(
            this.markOpenAnswer(
              section,
              question,
              response,
              attempt.mockTest.entryType,
            ),
          );
        }
      }
    }
    await Promise.all(openMarking);

    let totalMarks = 0;
    let score = 0;
    for (const section of attempt.mockTest.sections as any[]) {
      for (const question of this.sectionQuestions(section)) {
        if (question.type === 'INSTRUCTION') continue;
        totalMarks +=
          typeof question.config?.marks === 'number' ? question.config.marks : 1;
        const response = attempt.responses.find(
          (item: any) => item.slotKey === `q:${question.id}`,
        );
        score += this.earnedMarks(section, question, response);
      }
    }

    const percentage =
      totalMarks > 0 ? Math.round((score / totalMarks) * 100) : 0;
    const passMark = attempt.mockTest.passMark ?? 60;

    await this.prisma.mockTestAttempt.update({
      where: { id: attemptId },
      data: {
        status: 'COMPLETED',
        completedAt: new Date(),
        score,
        percentage,
        isPassed: percentage >= passMark,
      },
    });

    return this.getAttempt(attemptId, {
      sub: attempt.studentId,
      role: 'student',
    });
  }
}
