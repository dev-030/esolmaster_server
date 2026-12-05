import axios from 'axios';
// Shared Gemini JSON helper: src/common/gemini.ts (kept separate here for the PDF pipeline).
import { parseOffice } from 'officeparser';
import {
  ConflictException,
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/database/prisma.service';
import {
  AddQuestionsDto,
  CreateTaskDto,
  TaskQueryDto,
  TaskType,
} from './dto/task.dto';
import { UploadService } from 'src/upload/upload.service';
import { QuestionType } from 'src/database/prisma-client/enums';
import { UpdateTaskDto } from './dto/update-task.dto';
import { PaginationQueryDto } from 'common/dto/pagination.dto';
import { OpenAIService } from './openai.service';
import { randomUUID } from 'node:crypto';

@Injectable()
export class TaskService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly uploadService: UploadService,
    private readonly openaiService: OpenAIService,
  ) {}

  async createTask(
    dto: CreateTaskDto,
    userId: string,
    status: any,
    role: string,
    files?: Express.Multer.File[],
    passageImage?: Express.Multer.File,
    sectionImages: Express.Multer.File[] = [],
  ) {
    dto.content = await this.storeSectionImages(dto.content, sectionImages);

    const {
      title,
      type,
      content,
      entryType,
      words,
      questions,
      awardingBody,
      passMark,
      timeLimit,
      feedbackMode,
    } = dto;

    let vocabularyItemsData:
      | { wordName: string; definition: string; imageUrl?: string }[]
      | undefined;

    /**
     * Handle Vocabulary Words
     */
    if (type === TaskType.VOCABULARY && words?.length) {
      vocabularyItemsData = [];

      for (let i = 0; i < words.length; i++) {
        const word = words[i];
        let imageUrl = word.imageUrl;

        // Upload image if provided
        if (files?.[i]) {
          imageUrl = await this.uploadService.uploadSingleImage(
            files[i],
            'vocabulary_images',
          );
        }

        vocabularyItemsData.push({
          wordName: word.wordName,
          definition: word.definition,
          imageUrl,
        });
      }
    }
    let passageImageUrl: string | undefined;
    if (type === TaskType.READING && passageImage) {
      passageImageUrl =
        await this.uploadService.uploadSingleImage(passageImage);
    }

    /**
     * Create Task
     */
    return this.prisma.task.create({
      data: {
        title,
        type,
        status,
        folderId: dto.folderId,
        isPublic: role === 'admin',
        // Only admins may mark a task premium.
        isPremium: role === 'admin' ? (dto.isPremium ?? false) : false,
        timeLimit: timeLimit ?? null,
        feedbackMode: feedbackMode ?? 'IMMEDIATE',
        createdById: userId,

        /**
         * Reading Content
         */
        readingContent:
          (type === TaskType.READING || type === TaskType.LISTENING) && content
            ? {
                create: {
                  content,
                  entryType: entryType ?? [],
                  awardingBody,
                  passMark,
                  passLogic: dto.passLogic,
                  imageUrl: passageImageUrl,
                },
              }
            : undefined,

        /**
         * Grammar Content
         */
        grammarContent:
          type === TaskType.GRAMMAR && content && entryType?.length
            ? {
                create: {
                  content,
                  entryType,
                },
              }
            : undefined,

        /**
         * Vocabulary Words
         */
        vocabularyItems:
          type === TaskType.VOCABULARY && vocabularyItemsData?.length
            ? {
                createMany: {
                  data: vocabularyItemsData,
                },
              }
            : undefined,

        /**
         * Questions
         */
        questions: questions?.length
          ? {
              createMany: {
                data: questions.map((q) => ({
                  type: q.type as QuestionType,
                  order: q.order,
                  config: q.config as any,
                  criterionId: q.criterionId,
                })),
              },
            }
          : undefined,
      },

      include: {
        readingContent: true,
        grammarContent: true,
        vocabularyItems: true,
        questions: true,
      },
    });
  }

  async updateTask(
    taskId: string,
    dto: UpdateTaskDto,
    userId: string,
    role: string,
    files: Express.Multer.File[] = [],
  ) {
    const existingTask = await this.prisma.task.findUnique({
      where: { id: taskId },
      include: {
        readingContent: true,
        grammarContent: true,
        vocabularyItems: true,
        questions: true,
      },
    });

    if (!existingTask) {
      throw new NotFoundException('Task not found');
    }

    // optional ownership/permission logic
    if (role !== 'admin' && existingTask.createdById !== userId) {
      throw new ForbiddenException('You are not allowed to update this task');
    }

    const fileMap = new Map<string, Express.Multer.File>();
    for (const file of files) {
      fileMap.set(file.fieldname, file);
    }

    dto.content = await this.storeSectionImages(
      dto.content,
      files.filter((file) => file.fieldname === 'sectionImages'),
    );

    let newPassageImageUrl: string | undefined;
    const passageImage = fileMap.get('passageImage');
    if (passageImage) {
      newPassageImageUrl =
        await this.uploadService.uploadSingleImage(passageImage);
    }

    return this.prisma.$transaction(async (tx) => {
      /**
       * delete questions
       */
      if (dto.deleteQuestionIds?.length) {
        await tx.question.deleteMany({
          where: {
            id: { in: dto.deleteQuestionIds },
            taskId,
          },
        });
      }

      /**
       * update questions
       */
      if (dto.updateQuestions?.length) {
        await this.updateQuestionsInBulk(tx, taskId, dto.updateQuestions);
      }

      /**
       * append questions
       *
       * Created one-by-one (instead of createMany) so we can echo each new
       * row's real id back to the client keyed by its clientKey. This lets the
       * frontend autosave without re-inserting the same question on the next save.
       */
      const createdQuestions: { clientKey: string; id: string }[] = [];
      if (dto.newQuestions?.length) {
        const rows = dto.newQuestions.map((q) => ({
          id: randomUUID(),
          taskId,
          type: q.type as QuestionType,
          order: q.order,
          config: q.config,
          criterionId: q.criterionId,
          clientKey: q.clientKey,
        }));
        await tx.question.createMany({
          data: rows.map(({ clientKey, ...row }) => row),
        });
        createdQuestions.push(
          ...rows.flatMap(({ clientKey, id }) =>
            clientKey ? [{ clientKey, id }] : [],
          ),
        );
      }

      /**
       * delete words
       */
      if (dto.deleteWordIds?.length) {
        await tx.wordItem.deleteMany({
          where: {
            id: { in: dto.deleteWordIds },
            taskId,
          },
        });
      }

      /**
       * update words
       */
      if (dto.updateWords?.length) {
        for (const word of dto.updateWords) {
          const updateData: any = {};

          if (word.wordName !== undefined) updateData.wordName = word.wordName;
          if (word.definition !== undefined)
            updateData.definition = word.definition;

          if (word.removeImage) {
            updateData.imageUrl = null;
          }

          if (word.imageKey) {
            const imageFile = fileMap.get(`wordImage_${word.imageKey}`);
            if (imageFile) {
              updateData.imageUrl = await this.uploadService.uploadSingleImage(
                imageFile,
                'vocabulary_images',
              );
            }
          }

          await tx.wordItem.update({
            where: { id: word.id },
            data: updateData,
          });
        }
      }

      /**
       * append words
       */
      if (dto.newWords?.length) {
        for (const word of dto.newWords) {
          let imageUrl = word.imageUrl;

          if (word.imageKey) {
            const imageFile = fileMap.get(`wordImage_${word.imageKey}`);
            if (imageFile) {
              imageUrl = await this.uploadService.uploadSingleImage(
                imageFile,
                'vocabulary_images',
              );
            }
          }

          await tx.wordItem.create({
            data: {
              taskId,
              wordName: word.wordName,
              definition: word.definition,
              imageUrl,
            },
          });
        }
      }

      /**
       * update reading/grammar content
       */
      if (existingTask.type === 'READING' || existingTask.type === 'LISTENING') {
        const shouldUpdateReading =
          dto.content !== undefined ||
          dto.entryType !== undefined ||
          dto.removePassageImage ||
          newPassageImageUrl !== undefined ||
          dto.awardingBody !== undefined ||
          dto.passLogic !== undefined ||
          dto.passMark !== undefined;

        if (shouldUpdateReading) {
          if (existingTask.readingContent) {
            await tx.readingTask.update({
              where: { taskId },
              data: {
                content: dto.content ?? existingTask.readingContent.content,
                entryType:
                  dto.entryType ?? existingTask.readingContent.entryType,
                imageUrl:
                  newPassageImageUrl !== undefined
                    ? newPassageImageUrl
                    : dto.removePassageImage
                      ? null
                      : existingTask.readingContent.imageUrl,
                awardingBody:
                  dto.awardingBody ?? existingTask.readingContent.awardingBody,
                passLogic:
                  dto.passLogic ?? existingTask.readingContent.passLogic,
                passMark: dto.passMark ?? existingTask.readingContent.passMark,
              },
            });
          } else {
            await tx.readingTask.create({
              data: {
                taskId,
                content: dto.content ?? '',
                entryType: dto.entryType ?? [],
                passLogic: dto.passLogic,
                imageUrl: newPassageImageUrl,
              },
            });
          }
        }
      }

      if (existingTask.type === 'GRAMMAR') {
        const shouldUpdateGrammar =
          dto.content !== undefined || dto.entryType !== undefined;

        if (shouldUpdateGrammar) {
          if (existingTask.grammarContent) {
            await tx.grammarTask.update({
              where: { taskId },
              data: {
                content: dto.content ?? existingTask.grammarContent.content,
                entryType:
                  dto.entryType ?? existingTask.grammarContent.entryType,
              },
            });
          } else {
            await tx.grammarTask.create({
              data: {
                taskId,
                content: dto.content ?? '',
                entryType: dto.entryType ?? [],
              },
            });
          }
        }
      }

      /**
       * update base task
       */
      await tx.task.update({
        where: { id: taskId },
        data: {
          title: dto.title ?? existingTask.title,
          type: dto.type ?? existingTask.type,
          folderId: dto.folderId !== undefined ? dto.folderId : existingTask.folderId,
          isPublic:
            role === 'admin'
              ? (dto.isPublic ?? existingTask.isPublic)
              : existingTask.isPublic,
          isPremium:
            role === 'admin'
              ? (dto.isPremium ?? existingTask.isPremium)
              : existingTask.isPremium,
          status: dto.status ?? existingTask.status,
          timeLimit: dto.timeLimit !== undefined ? dto.timeLimit : existingTask.timeLimit,
          feedbackMode: dto.feedbackMode !== undefined ? dto.feedbackMode : existingTask.feedbackMode,
        },
      });

      /**
       * Re-sequence the whole task's questions grouped by type so that after
       * adds/deletes the ordering is always contiguous (1..N) with all MCQs
       * first, then all gap-fills, etc. — no gaps, no cross-type collisions.
       */
      await this.normalizeTaskQuestionOrder(tx, taskId);

      const task = await tx.task.findUnique({
        where: { id: taskId },
        include: {
          readingContent: true,
          grammarContent: true,
          vocabularyItems: true,
          questions: {
            orderBy: { order: 'asc' },
          },
        },
      });

      return { ...task, createdQuestions };
    }, { timeout: 15_000 });
  }

  private async storeSectionImages(
    content?: string,
    files: Express.Multer.File[] = [],
  ): Promise<string | undefined> {
    if (!content || (!content.includes('__SECTION_IMAGE_') && files.length === 0)) {
      return content;
    }

    let parsed: { sections?: { imageUrl?: string }[] };
    try {
      parsed = JSON.parse(content);
    } catch {
      throw new BadRequestException('Assessment content must be valid JSON');
    }

    const markers = (parsed.sections || []).flatMap((section) => {
      const match = section.imageUrl?.match(/^__SECTION_IMAGE_(\d+)__$/);
      return match ? [Number(match[1])] : [];
    });
    if (
      markers.length !== files.length ||
      markers.some((index) => index < 0 || index >= files.length)
    ) {
      throw new BadRequestException('One or more section images are missing');
    }

    const imageUrls = await Promise.all(
      files.map((file) =>
        this.uploadService.uploadSingleImage(file, 'task_images'),
      ),
    );

    for (const section of parsed.sections || []) {
      const match = section.imageUrl?.match(/^__SECTION_IMAGE_(\d+)__$/);
      if (match) {
        const imageUrl = imageUrls[Number(match[1])];
        if (!imageUrl) throw new BadRequestException('A section image is missing');
        section.imageUrl = imageUrl;
      }
    }

    return JSON.stringify(parsed);
  }

  private async updateQuestionsInBulk(
    tx: any,
    taskId: string,
    questions: NonNullable<UpdateTaskDto['updateQuestions']>,
  ) {
    await tx.$executeRaw`
      UPDATE "Question" AS question
      SET
        "type" = COALESCE(changes.type::"QuestionType", question."type"),
        "order" = COALESCE(changes."order", question."order"),
        "config" = COALESCE(changes.config, question."config"),
        "criterionId" = COALESCE(changes."criterionId", question."criterionId")
      FROM jsonb_to_recordset(${JSON.stringify(questions)}::jsonb)
        AS changes(id text, type text, "order" integer, config jsonb, "criterionId" text)
      WHERE question.id = changes.id
        AND question."taskId" = ${taskId}
    `;
  }

  // Deterministic display/answer ordering: questions are grouped by type in this
  // priority, and numbered 1..N across the whole task.
  private static readonly QUESTION_TYPE_ORDER: QuestionType[] = [
    QuestionType.MCQ,
    QuestionType.GAP_FILL,
    QuestionType.WORD_BOX_MATCH,
    QuestionType.MATCHING,
    QuestionType.QUESTION_ANSWER,
    QuestionType.ORDERING,
  ];

  private normalizeImportedQuestion(question: any, sectionInstruction = '') {
    const normalized = {
      ...question,
      content: typeof question?.content === 'string' ? question.content.trim() : '',
      config: { ...(question?.config || {}) },
    };

    if (normalized.type !== 'GAP_FILL') return normalized;

    let foundGap = false;
    normalized.content = normalized.content
      .replace(/\[(?:gap|blank)\]/gi, '__')
      .replace(/_{2,}|\.{3,}|…+/g, '__')
      .replace(/__/g, () => {
        if (foundGap) return '';
        foundGap = true;
        return '__';
      })
      .replace(/\s{2,}/g, ' ')
      .trim();

    if (!foundGap && /\([^()]+\)/.test(normalized.content)) {
      normalized.content = normalized.content.replace(/\s*(\([^()]+\))/, ' __ $1');
      foundGap = true;
    }

    let options = Array.isArray(normalized.config.options)
      ? normalized.config.options
          .map((option: unknown) => String(option ?? '').trim())
          .filter(Boolean)
      : [];
    const answer = String(
      normalized.config.answer ?? normalized.config.correctAnswer ?? '',
    ).trim();
    let correctIndex = Number.isInteger(normalized.config.correctIndex)
      ? normalized.config.correctIndex
      : -1;

    if (answer && (correctIndex < 0 || correctIndex >= options.length)) {
      correctIndex = options.findIndex(
        (option: string) => option.toLowerCase() === answer.toLowerCase(),
      );
    }

    const correctAnswer = answer || (
      correctIndex >= 0 && correctIndex < options.length ? options[correctIndex] : ''
    );
    const asksForWrittenAnswer =
      /\b(?:write|type|enter|fill|complete)\b[\s\S]{0,100}\b(?:gap|blank|answer|sentence|correct form)\b/i.test(sectionInstruction) ||
      /\b(?:gap|blank)\b[\s\S]{0,100}\b(?:write|type|enter|fill|complete)\b/i.test(sectionInstruction) ||
      /\([^()]+\)/.test(normalized.content);

    if (asksForWrittenAnswer && correctAnswer) {
      normalized.type = 'QUESTION_ANSWER';
      normalized.config = { answer: correctAnswer };
      return normalized;
    }

    if (foundGap && options.length >= 2 && correctIndex >= 0 && correctIndex < options.length) {
      normalized.config = { options, correctIndex };
      return normalized;
    }

    // The app's GAP_FILL control is choice-based. Preserve an answer-only
    // source as a text question instead of rendering empty answer buttons.
    normalized.type = 'QUESTION_ANSWER';
    normalized.config = { answer: correctAnswer };
    return normalized;
  }

  private async normalizeTaskQuestionOrder(tx: any, taskId: string) {
    const questions = await tx.question.findMany({
      where: { taskId },
      select: { id: true, type: true, order: true, createdAt: true },
    });

    const priority = (t: QuestionType) => {
      const idx = TaskService.QUESTION_TYPE_ORDER.indexOf(t);
      return idx === -1 ? TaskService.QUESTION_TYPE_ORDER.length : idx;
    };

    const sorted = [...questions].sort((a, b) => {
      const pa = priority(a.type);
      const pb = priority(b.type);
      if (pa !== pb) return pa - pb;
      if (a.order !== b.order) return a.order - b.order;
      return a.createdAt.getTime() - b.createdAt.getTime();
    });

    const changed = sorted.flatMap((question, index) =>
      question.order === index + 1
        ? []
        : [{ id: question.id, order: index + 1 }],
    );
    if (changed.length) {
      await tx.$executeRaw`
        UPDATE "Question" AS question
        SET "order" = changes."order"
        FROM jsonb_to_recordset(${JSON.stringify(changed)}::jsonb)
          AS changes(id text, "order" integer)
        WHERE question.id = changes.id
          AND question."taskId" = ${taskId}
      `;
    }
  }

  async addQuestionsToTask(taskId: string, questions: AddQuestionsDto) {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId },
      include: { questions: true },
    });
    if (!task) throw new NotFoundException('Task not found');
    if (task.questions.length > 0) {
      throw new ConflictException('Questions already added to this task');
    }
    return this.prisma.task.update({
      where: { id: taskId },
      data: {
        questions: {
          createMany: {
            data: questions.questions.map((q) => ({
              type: q.type as QuestionType,
              order: q.order,
              config:
                typeof q.config === 'string' ? JSON.parse(q.config) : q.config,
            })),
          },
        },
      },
      include: {
        questions: true,
        vocabularyItems: true, // Useful to see the words associated
      },
    });
  }

  async getTasksWords(taskId: string, search?: string) {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId },
      include: {
        vocabularyItems: true,
      },
    });
    if (!task) throw new NotFoundException('Task not found');
    if (search) {
      task.vocabularyItems = task.vocabularyItems.filter((item) =>
        item.wordName.toLowerCase().includes(search.toLowerCase()),
      );
    }
    return task.vocabularyItems;
  }

  async findAll(role: string, userId: string, query: TaskQueryDto) {
    const { page = 1, limit = 10, status, folderId } = query;

    const where: any = {};

    if (status) where.status = status;
    if (query.isPremium !== undefined) where.isPremium = query.isPremium;
    if (folderId !== undefined) {
      where.folderId = folderId === 'null' ? null : folderId;
    }

    if (role === 'teacher') {
      where.OR = [
        { createdById: userId },
        { isPublic: true, status: 'APPROVED' },
      ];
    }

    const [rawData, total] = await this.prisma.$transaction([
      this.prisma.task.findMany({
        where,
        include: {
          createdBy: { select: { email: true, firstName: true, lastName: true } },
          // Teachers only see which of THEIR OWN classes use this task
          // (a shared/public task may be attached to other teachers'
          // classes too, which shouldn't be exposed). Admins see all.
          classTasks: {
            where: role === 'teacher' ? { class: { teacherId: userId } } : undefined,
            select: { class: { select: { id: true, name: true } } },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),

      this.prisma.task.count({ where }),
    ]);

    const data = rawData.map(({ classTasks, ...task }) => ({
      ...task,
      classes: classTasks.map((ct) => ct.class),
    }));

    return {
      data,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async findOne(id: string, user: { role: string; sub: string }) {
    const task = await this.prisma.task.findUnique({
      where: { id },
      include: {
        readingContent: true,
        grammarContent: true,
        vocabularyItems: true,
        questions: { orderBy: { order: 'asc' } },
      },
    });

    if (!task) throw new NotFoundException('Task not found');
    const ownsTask = task.createdById === user.sub;
    if (user.role !== 'admin' && !ownsTask && (!task.isPublic || task.status !== 'APPROVED')) {
      throw new ForbiddenException('This activity is not available.');
    }

    // Listing a premium activity is fine for discovery, but its content must
    // not be readable unless the teacher's active package contains it.
    if (user.role === 'teacher' && task.isPremium && !ownsTask) {
      const subscription = await this.prisma.userSubscription.findUnique({
        where: { userId: user.sub },
        select: { planId: true, billingStatus: true },
      });
      const hasAccess = Boolean(
        subscription && ['ACTIVE', 'TRIALING', 'CANCELING'].includes(subscription.billingStatus),
      );
      if (!hasAccess) {
        throw new ForbiddenException('An active package is required to view this premium activity.');
      }

      const entitlement = await this.prisma.planPremiumTask.findUnique({
        where: { planId_taskId: { planId: subscription!.planId, taskId: task.id } },
        select: { id: true },
      });
      if (!entitlement) {
        throw new ForbiddenException('Your package does not include this premium activity.');
      }
    }
    return task;
  }

  async updateStatus(id: string, status: any) {
    return this.prisma.task.update({
      where: { id },
      data: { status },
    });
  }

  async deleteTask(id: string, user: any) {
    const task = await this.prisma.task.findUnique({
      where: { id },
      include: {
        questions: { select: { id: true } },
        classTasks: {
          select: {
            id: true,
            scheduledTask: { select: { id: true } },
          },
        },
      },
    });
    
    if (!task) {
      throw new NotFoundException('Task not found');
    }

    if (user.role !== 'admin' && task.createdById !== user.sub) {
      throw new ForbiddenException('You can only delete your own tasks');
    }

    const questionIds = task.questions.map((q) => q.id);
    const classTaskIds = task.classTasks.map((ct) => ct.id);
    const scheduledTaskIds = task.classTasks
      .map((ct) => ct.scheduledTask?.id)
      .filter((schedId): schedId is string => Boolean(schedId));

    // Find all attempts tied directly to this task or its scheduled tasks
    const attempts = await this.prisma.attempt.findMany({
      where: {
        OR: [
          { taskId: id },
          ...(scheduledTaskIds.length > 0
            ? [{ scheduledTaskId: { in: scheduledTaskIds } }]
            : []),
        ],
      },
      select: { id: true },
    });
    const attemptIds = attempts.map((a) => a.id);

    await this.prisma.$transaction(async (tx) => {
      // 1. Delete student activities related to attempts or scheduled tasks
      if (attemptIds.length > 0 || scheduledTaskIds.length > 0) {
        await tx.studentActivity.deleteMany({
          where: {
            OR: [
              ...(attemptIds.length > 0 ? [{ attemptId: { in: attemptIds } }] : []),
              ...(scheduledTaskIds.length > 0
                ? [{ scheduledTaskId: { in: scheduledTaskIds } }]
                : []),
            ],
          },
        });
      }

      // 2. Delete student answers related to attempts or questions
      if (attemptIds.length > 0 || questionIds.length > 0) {
        await tx.studentAnswer.deleteMany({
          where: {
            OR: [
              ...(attemptIds.length > 0 ? [{ attemptId: { in: attemptIds } }] : []),
              ...(questionIds.length > 0 ? [{ questionId: { in: questionIds } }] : []),
            ],
          },
        });
      }

      // 3. Delete attempts
      if (attemptIds.length > 0) {
        await tx.attempt.deleteMany({
          where: { id: { in: attemptIds } },
        });
      }

      // 4. Delete ClassScheduledTasks
      if (scheduledTaskIds.length > 0) {
        await tx.classScheduledTask.deleteMany({
          where: { id: { in: scheduledTaskIds } },
        });
      }

      // 5. Delete ClassTasks
      if (classTaskIds.length > 0) {
        await tx.classTask.deleteMany({
          where: { id: { in: classTaskIds } },
        });
      }

      // 6. Delete PlanPremiumTask
      await tx.planPremiumTask.deleteMany({
        where: { taskId: id },
      });

      // 7. Finally delete the task (cascades questions, reading, grammar, vocab)
      await tx.task.delete({
        where: { id },
      });
    });
    
    return { success: true };
  }

  async getAllScheduledTasks(user: any, pagination: PaginationQueryDto) {
    const role = user.role;
    const userId = user.sub;

    const page = pagination.page ?? 1;
    const limit = pagination.limit ?? 10;
    const skip = (page - 1) * limit;

    // -----------------------------
    // WHERE FILTER
    // -----------------------------
const where =
  role === 'student'
    ? {
        isActive: true,
        OR: [{ dueAt: null }, { dueAt: { gte: new Date() } }],
        classTask: {
          class: {
            students: {
              some: {
                id: userId,
              },
            },
          },
        },
      }
    : {
        classTask: {
          class: {
            teacherId: userId,
          },
        },
      };
    // -----------------------------
    // QUERY
    // -----------------------------
    const [scheduledTasks, total] = await this.prisma.$transaction([
      this.prisma.classScheduledTask.findMany({
        where,
        skip,
        take: limit,
        orderBy: { scheduledAt: 'desc' },

        include: {
          classTask: {
            include: {
              class: {
                select: {
                  id: true,
                  name: true,
                  teacherId: true,
                  _count: {
                    select: {
                      students: true,
                    },
                  },
                },
              },
              task: {
                select: {
                  id: true,
                  title: true,
                  type: true,
                  _count: {
                    select: {
                      questions: true,
                    },
                  },
                },
              },
            },
          },

          attempts: {
            where:
              role === 'student'
                ? { studentId: userId }
                : { status: 'COMPLETED' },

            select: {
              id: true,
              status: true,
              _count: {
                select: {
                  answers: true,
                },
              },
            },
          },
        },
      }),

      this.prisma.classScheduledTask.count({ where }),
    ]);

    // -----------------------------
    // RESPONSE MAPPING
    // -----------------------------
    const data = scheduledTasks.map((st) => {
      const className = st.classTask.class.name;
      const totalStudents = st.classTask.class._count.students;
      const totalQuestions = st.classTask.task._count.questions;

      // -----------------------------
      // TEACHER VIEW
      // -----------------------------
      if (role !== 'student') {
        const completedStudents = st.attempts.length;

        const completionRate =
          totalStudents === 0
            ? 0
            : Math.round((completedStudents / totalStudents) * 100);

        return {
          scheduledTaskId: st.id,
          title: st.classTask.task.title,
          type: st.classTask.task.type,

          className,

          totalQuestions,
          totalStudents,
          completedStudents,
          completionRate,

          scheduledAt: st.scheduledAt,
          dueAt: st.dueAt,
        };
      }

      // -----------------------------
      // STUDENT VIEW
      // -----------------------------
      const attempt = st.attempts[0];

      let answeredQuestions = 0;
      let status = 'NOT_STARTED';

      if (attempt) {
        answeredQuestions = attempt._count.answers;

        if (attempt.status === 'COMPLETED') {
          status = 'COMPLETED';
        } else {
          status = 'IN_PROGRESS';
        }
      }

      const progressPercentage =
        totalQuestions === 0
          ? 0
          : Math.round((answeredQuestions / totalQuestions) * 100);

      return {
        scheduledTaskId: st.id,
        title: st.classTask.task.title,
        type: st.classTask.task.type,

        className,

        totalQuestions,
        answeredQuestions,
        progressPercentage,
        status,

        scheduledAt: st.scheduledAt,
        dueAt: st.dueAt,
      };
    });

    // -----------------------------
    // FINAL RESPONSE
    // -----------------------------
    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }  async importPdf(file: Express.Multer.File) {
    if (!file) throw new NotFoundException('No file provided');

    console.log('--- DOCUMENT RECEIVED ---', file.originalname, file.size, 'bytes');

    // Parse the document text
    const extension = file.originalname.split('.').pop()?.toLowerCase();
    let rawText = '';
    
    // Only run local extraction if we are using Gemini (or not OpenAI)
    if (process.env.AI_PROVIDER !== 'openai') {
      if (extension === 'txt') {
        rawText = file.buffer.toString('utf-8');
      } else if (extension === 'doc') {
        const WordExtractor = require('word-extractor');
        const extracted = await new WordExtractor().extract(file.buffer);
        rawText = extracted.getBody();
      } else {
        const { parseOffice } = require('officeparser');
        const ast = await parseOffice(file.buffer, { fileType: extension as any });
      }
    }    const prompt = `You are a highly accurate UK ESOL assessment and practice-material digitization assistant.
Your goal is to extract the logical structure of this paper, preserving meaning, digitizing all questions and answers, and identifying the exact visual boundaries of all reading context materials.

## 1. CRITICAL: OUTPUT FORMAT
- Return ONLY valid JSON. Do not use Markdown fences or add commentary.
- MCQ DEDUPLICATION: For MCQs, output ONLY \`options\` and \`correctIndex\` inside \`config\`. Do NOT include a redundant \`answer\` string.
- GAP_FILL is a choice-based digital control. Use it ONLY when the learner must choose from explicit answer options shown for that individual question. Its config MUST contain at least two non-empty \`options\` and a valid zero-based \`correctIndex\`. Do not emit \`answer\` for GAP_FILL.
- QUESTION_ANSWER is a free-text control. Its config MUST be \`{"answer":"..."}\`.
- EVIDENCE: Keep 'evidence' ultra-short (max 2-5 words).
- EXPLANATION: Every question except INSTRUCTION must include a concise learner-facing \`explanation\` stating why the answer is correct, based only on the document. Use an empty string only for INSTRUCTION items.

## 2. DOCUMENT IDENTIFICATION
Determine the documentType: "CANDIDATE_PAPER", "TUTOR_COPY", "ASSESSOR_PACK", "SAMPLE_PAPER", "PRACTICE_PAPER", or "UNKNOWN".
If one PDF contains candidate content mixed with assessor notes, distinguish them.

## 3. SECTION & QUESTION EXTRACTION
- Extract every Task/Section title (e.g. "Task 1") and its overall instruction.
- Extract every question. Do NOT include the question number in the extracted text (e.g. extract "What is..." instead of "1. What is...").
- Do NOT include MCQ options (a, b, c, d) inside the 'content' string. The options belong ONLY in 'config.options'.
- Do NOT extract repeated headers, footers, page numbers, marking grids, or candidate detail boxes.
- NEVER invent sections or fake questions.
- If a worksheet states a question count, extract exactly that many numbered questions. Worked examples are not questions.
- Lines labelled "Answer:" or "Why:" beneath a numbered item are the tutor answer key and explanation for that item. Never turn those lines into extra questions or include them in the question content.

### WRITTEN BLANKS VS CHOICE-BASED GAPS (MANDATORY)
- Classify by what the learner is instructed to DO, not by the presence of a blank line.
- If the learner must write, type, enter, complete, or fill an answer in a gap, use QUESTION_ANSWER. Keep the blank at its original position as exactly \`__\`, preserve bracketed cues such as \`(study)\`, and put only the correct written response in \`config.answer\`.
- A shared WORD BOX is supporting material, not a separate set of answer buttons. If the instruction says to write words from the box into the gaps, use QUESTION_ANSWER for every numbered sentence. Do not copy the word box into each question's options.
- A bracketed base verb such as \`(study)\` is a grammar cue, not an answer option. A sentence such as \`He __ (study) English every evening.\` is QUESTION_ANSWER with \`{"answer":"studies"}\`.
- Use GAP_FILL only when the source explicitly presents selectable choices for that individual blank and asks the learner to choose/select one. Every GAP_FILL content string must contain exactly one \`__\` and must preserve the original choices; never invent distractors.
- NEVER output \`[gap]\`, \`[blank]\`, a long underline, or append another blank at the end.

## 4. PAPER-TO-DIGITAL TRANSFORMATION (CRITICAL)
Convert physical interactions into digital-friendly questions while preserving the exact meaning:
- Physical: "Underline the postcode." -> Digital: "What is the postcode? Write it below."
- Physical: "Tick two boxes." -> Digital: "Which two options are correct?" (Use MCQ if choices exist).
Do NOT invent fake MCQ options if none exist. Use QUESTION_ANSWER instead.

## 5. CRITERIA, MAPPING & PASS MARK (MANDATORY EXTRACTION)
- CRITICAL: You MUST thoroughly scan the entire document (especially the first/last pages) for a marking grid, criteria checklist, or learning outcomes (e.g., "1.1 Read correctly", "2.1 Punctuation").
- Extract ALL found criteria into the 'paperCriteria' array (code and description). Do not skip this!
- If a specific minimum mark to pass the paper is stated (e.g., "Pass mark is 18/24" or "Pass mark: 18"), extract the raw integer into 'passMark' (e.g. 18).
- CRITICAL: ESOL papers often map questions to criteria using tiny margin notes, small boxes, or brackets next to the question (e.g. "[1.1]", "2.3"). You MUST actively look for these and extract this code into the question's 'mappedCriterion' field. Failure to map criteria will ruin the assessment logic.

## 6. ANSWER EXTRACTION & VERIFICATION
For every question, determine 'answerState':
- PRINTED: Use ONLY when there is strong evidence it is the official printed answer key.
- AI_SOLVED: If no official answer is printed, read the source text and solve it using ONLY document evidence.
- UNKNOWN: If there is not enough evidence to solve it. NEVER GUESS.
Set 'evidence' to an ultra-concise citation (max 2-5 words, e.g. "Header date", "Line 4 text").

## 7. CONTEXT DETECTION & BOUNDARY RULES (CRITICAL)
For every reading passage / context item (cards, letters, postcards, advertisements, notices, articles):
- "page": Exact 1-indexed page number.
- "box_2d": [ymin, xmin, ymax, xmax] as normalized integers from 0 to 1000 (0 = top/left edge, 1000 = bottom/right edge).
- "purpose": Brief description (e.g. "Task 1 Postcard").
- "confidence": "HIGH", "MEDIUM", or "LOW".

BOUNDARY CALCULATION RULES:
1. OUTERMOST VISUAL FRAME FIRST: If an outer border, frame, card shape, or decorative boundary exists (e.g., striped airmail postcard borders, black stroke boxes), encompass the ENTIRE outer border. Coordinates must sit completely OUTSIDE the border lines with a 10–20 unit breathing margin.
2. LETTERS & FORMAL DOCUMENTS: Passage ALWAYS starts at the topmost sender address / hospital header (NOT at "Dear ...") and extends through the bottom signature/printed name.
3. POSTCARDS & ADS: Include all stamps, postmarks, recipient addresses, logos, accessibility/parking icons, URLs, and phone numbers.
4. EXAM INSTRUCTIONS EXCLUSION: Generic instructions above the container (e.g., "Task 1 (Guide time...)", "Read the text...") are NOT part of the context. ymin starts immediately above the container's top border.

## 8. OUTPUT SCHEMA
Return ONLY valid JSON matching this structure:
{
  "documentType": "CANDIDATE_PAPER",
  "passMark": 18,
  "paperCriteria": [
    { "code": "1.1", "description": "Read and understand short texts" }
  ],
  "sections": [
    {
      "sectionIndex": 1,
      "title": "Task 1",
      "instruction": "Read the text and answer questions 1 to 5.",
      "contextRegions": [
        {
          "page": 2,
          "box_2d": [157, 85, 476, 915],
          "purpose": "Task 1 Postcard",
          "confidence": "HIGH"
        }
      ]
    }
  ],
  "questions": [
    {
      "sectionIndex": 1,
      "mappedCriterion": "1.1",
      "type": "MCQ",
      "content": "What is the date of the event?",
      "explanation": "The event date in the header is 12th October.",
      "marks": 1,
      "answerState": "AI_SOLVED",
      "confidence": "HIGH",
      "evidence": "Header date",
      "config": {
        "options": ["10th October", "12th October", "14th October"],
        "correctIndex": 1
      }
    },
    {
      "sectionIndex": 1,
      "type": "QUESTION_ANSWER",
      "content": "He __ (study) English every evening.",
      "explanation": "With he, study changes to studies in the present simple.",
      "marks": 1,
      "answerState": "PRINTED",
      "confidence": "HIGH",
      "evidence": "Printed answer",
      "config": {
        "answer": "studies"
      }
    }
  ]
}\`;
}`;

    let responseText = '';
    let metadata: any = {};

    if (process.env.AI_PROVIDER === 'openai') {
      try {
        const aiResult = await this.openaiService.extractPdf(prompt, file);
        responseText = aiResult.responseText;
        metadata = aiResult.metadata;
      } catch (err: any) {
        console.error('OpenAI failed:', err.response?.data || err.message);
        throw err;
      }
    } else {
      const geminiHeaders = {
        'x-goog-api-key': process.env.GEMINI_API_KEY,
        'Content-Type': 'application/json',
      };

      const prepStart = performance.now();
      const pdfBase64 = file.buffer.toString('base64');
      const prepTime = ((performance.now() - prepStart) / 1000).toFixed(3);

      const requestStart = performance.now();
      let firstChunkTime: number | null = null;
      let completeText = '';
      let usage: any = null;

      const CANDIDATE_MODELS = [
        'gemini-3.6-flash',
        'gemini-3.5-flash',
        'gemini-2.5-flash',
      ];

      let res: any = null;
      let usedModel = '';
      let lastError: any = null;

      for (const model of CANDIDATE_MODELS) {
        try {
          console.log(`[Gemini Pipeline] PDF Base64 Encoded in ${prepTime}s. Attempting model ${model}...`);
          res = await axios.post(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
            { 
              contents: [{ 
                role: 'user', 
                parts: [
                  { 
                    inline_data: {
                      mime_type: 'application/pdf',
                      data: pdfBase64
                    }
                  },
                  { text: prompt }
                ] 
              }], 
              generationConfig: { 
                responseMimeType: 'application/json',
                temperature: 0,
              } 
            },
            { 
              headers: geminiHeaders, 
              timeout: 120000 
            }
          );
          usedModel = model;
          break;
        } catch (err: any) {
          lastError = err;
          const status = err.response?.status;
          const errMsg = err.response?.data?.error?.message || err.message;
          console.warn(`[Gemini] Model ${model} failed (${status || 'Network Error'}: ${errMsg}). Failing over to next model immediately...`);
        }
      }

      if (!res) {
        throw new Error(`All Gemini models failed: ${lastError?.response?.data?.error?.message || lastError?.message}`);
      }

      const totalEnd = performance.now();
      const totalApi = ((totalEnd - requestStart) / 1000).toFixed(2);
      usage = res.data.usageMetadata;
      const parts = res.data.candidates[0].content.parts || [];
      responseText = parts.map((p: any) => p.text || '').join('\n').trim();

      console.log(`\n================= GEMINI API BENCHMARK =================`);
      console.log(`🤖 Active Model:           ${usedModel}`);
      console.log(`⚡ PDF Prep / Base64:       ${prepTime}s`);
      console.log(`⏱️  Total API Latency:       ${totalApi}s`);
      console.log(`📥 Input Tokens (PDF):      ${usage?.promptTokenCount?.toLocaleString() ?? 'N/A'}`);
      console.log(`📤 Output Tokens (JSON):    ${usage?.candidatesTokenCount?.toLocaleString() ?? 'N/A'}`);
      console.log(`📊 Total Tokens:            ${usage?.totalTokenCount?.toLocaleString() ?? 'N/A'}`);
      console.log(`========================================================\n`);

      metadata = {
        prepTime: `${prepTime}s`,
        latency: `${totalApi}s`,
        inputTokens: usage?.promptTokenCount ?? 0,
        outputTokens: usage?.candidatesTokenCount ?? 0,
        totalTokens: usage?.totalTokenCount ?? 0
      };
    }

    
    let match = responseText.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
    if (match) {
      responseText = match[1];
    } else {
      // Fallback: extract from first '{' to avoid conversational text turning into array elements
      const openBrace = responseText.indexOf('{');
      if (openBrace !== -1) {
        responseText = responseText.substring(openBrace);
      }
    }

    let parsed;
    try {
      const { jsonrepair } = require('jsonrepair');
      const repaired = jsonrepair(responseText.trim());
      parsed = JSON.parse(repaired);
      
      // If jsonrepair wrapped conversational text and JSON into an array, find the valid object
      if (Array.isArray(parsed)) {
        parsed = parsed.find(item => typeof item === 'object' && item !== null && (item.sections || item.questions)) || parsed;
      }
    } catch (err: any) {
      console.error("JSON Parsing failed!");
      const match = err.message.match(/position (\d+)/);
      if (match) {
        const pos = parseInt(match[1], 10);
        const snippet = responseText.substring(Math.max(0, pos - 50), Math.min(responseText.length, pos + 50));
        console.error(`Error around position ${pos}: ...${snippet}...`);
      }
      throw err;
    }
    const sectionInstructions = new Map<number, string>(
      (Array.isArray(parsed.sections) ? parsed.sections : []).map((section: any) => [
        section.sectionIndex,
        String(section.instruction ?? ''),
      ]),
    );
    parsed.questions = Array.isArray(parsed.questions)
      ? parsed.questions.map((question: any) =>
          this.normalizeImportedQuestion(
            question,
            sectionInstructions.get(question.sectionIndex) ?? '',
          ),
        )
      : [];

    // Backend Validation with Severity
    const validSectionsCount = parsed.sections ? parsed.sections.length : 0;
    const globalErrors: string[] = [];
    const globalWarnings: string[] = [];
    
    if (parsed.questions) {
      for (const q of parsed.questions) {
        q.validation = { errors: [], warnings: [], reviewRequired: [] };
        
        const validSectionIndices = parsed.sections ? parsed.sections.map((s: any) => s.sectionIndex) : [];
        if (typeof q.sectionIndex !== 'number' || !validSectionIndices.includes(q.sectionIndex)) {
          const msg = `Invalid sectionIndex ${q.sectionIndex}`;
          q.validation.errors.push(msg);
          globalErrors.push(msg);
        }
        
        if (q.type === 'MCQ') {
          if (!q.config || !q.config.options || q.config.options.length < 2) {
             const msg = "Invalid MCQ: Must have at least 2 options.";
             q.validation.errors.push(msg);
             globalErrors.push(msg);
          }
          if (q.config && typeof q.config.correctIndex === 'number') {
             if (q.config.correctIndex < 0 || q.config.correctIndex >= (q.config.options?.length || 0)) {
                 const msg = `MCQ correctIndex out of bounds: ${q.config.correctIndex}`;
                 q.validation.errors.push(msg);
                 globalErrors.push(msg);
             }
          }
        }

        if (q.type === 'GAP_FILL') {
          const options = q.config?.options;
          const gapCount = (q.content?.match(/__/g) || []).length;
          if (!Array.isArray(options) || options.length < 2 || options.some((option: unknown) => !String(option ?? '').trim())) {
            const msg = 'Invalid gap fill: Must have at least 2 non-empty options.';
            q.validation.errors.push(msg);
            globalErrors.push(msg);
          }
          if (gapCount !== 1) {
            const msg = 'Invalid gap fill: Must contain exactly one __ marker.';
            q.validation.errors.push(msg);
            globalErrors.push(msg);
          }
        }

        if (q.type === 'QUESTION_ANSWER' && !String(q.config?.answer ?? '').trim()) {
          const msg = 'Missing answer for text question.';
          q.validation.reviewRequired.push(msg);
          globalWarnings.push(msg);
        }
        
        if (q.answerState === 'UNKNOWN') {
           q.validation.reviewRequired.push("Answer is UNKNOWN. Teacher must solve.");
        }
        if (q.confidence === 'LOW') {
           q.validation.reviewRequired.push("Low confidence answer. Teacher review advised.");
        }
      }
    }
    
    parsed.validationReport = { errors: globalErrors, warnings: globalWarnings };

    // Process and normalize context regions
    if (parsed.sections?.some((s: any) => s.contextRegions?.length > 0)) {
      for (const section of parsed.sections) {
        if (section.contextRegions?.length > 0) {
          for (const r of section.contextRegions) {
            section.validation = section.validation || { errors: [], warnings: [], reviewRequired: [] };
            
            if (r.page < 1) {
              section.validation.errors.push("Invalid page number.");
              globalErrors.push("Invalid page number for context crop.");
              continue;
            }
            let left = typeof r.left === 'number' ? r.left : (r.x || 0);
            let top = typeof r.top === 'number' ? r.top : (r.y || 0);
            let right = typeof r.right === 'number' ? r.right : undefined;
            let bottom = typeof r.bottom === 'number' ? r.bottom : undefined;
            
            // Support Gemini native box_2d format: [ymin, xmin, ymax, xmax] scaled 0 to 1000
            if (Array.isArray(r.box_2d) && r.box_2d.length === 4) {
              const [ymin, xmin, ymax, xmax] = r.box_2d;
              top = Number((ymin / 1000).toFixed(4));
              left = Number((xmin / 1000).toFixed(4));
              bottom = Number((ymax / 1000).toFixed(4));
              right = Number((xmax / 1000).toFixed(4));
            }
            
            if (right === undefined) { right = left + (r.width || 0); }
            if (bottom === undefined) { bottom = top + (r.height || 0); }

            const width = Number((right - left).toFixed(4));
            const height = Number((bottom - top).toFixed(4));

            // Enrich contextRegion with full coordinates
            r.left = left;
            r.top = top;
            r.right = right;
            r.bottom = bottom;
            r.width = width;
            r.height = height;
            r.derivedWidth = width;
            r.derivedHeight = height;

            if (left < 0 || top < 0 || right > 1 || bottom > 1 || left >= right || top >= bottom) {
              section.validation.errors.push("Crop coordinates out of bounds or invalid.");
              globalErrors.push("Crop coordinates out of bounds.");
              console.warn(`⚠️ [Crop Warning] Coordinates out of bounds for section "${section.title}"`);
              continue;
            }
            if (r.confidence === 'LOW' || r.confidence === 'MEDIUM') {
              section.validation.reviewRequired.push(`Context crop confidence is ${r.confidence}. Please review boundaries.`);
            }
          }
        }
      }
    }

    const crypto = require('crypto');
    const uuidv4 = () => crypto.randomUUID();

    // Map sections
    const sectionsWithIds = (parsed.sections || []).map((s: any) => ({
      ...s,
      id: uuidv4(),
      content: s.content || "",
      imageUrl: s.imageUrl || ""
    }));

    // Map questions
    const questionsWithIds = (parsed.questions || []).map((q: any) => {
      const parentSection = sectionsWithIds.find((s: any) => s.sectionIndex === q.sectionIndex);
      const secId = parentSection ? parentSection.id : undefined;
      const { sectionIndex, ...rest } = q;
      return {
        ...rest,
        id: uuidv4(),
        sectionId: secId
      };
    });

    return {
      documentType: parsed.documentType || 'UNKNOWN',
      passMark: parsed.passMark || null,
      paperCriteria: parsed.paperCriteria || [],
      sections: sectionsWithIds,
      questions: questionsWithIds,
      validationReport: parsed.validationReport,
      metadata: typeof metadata !== 'undefined' ? metadata : {}
    };
  }
}
