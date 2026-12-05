import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { PrismaService } from 'src/database/prisma.service';
import { SubmitAnswerDto, WritingCheckDto } from './dto/attempt.dto';
import { judgeAnswer } from './judge/judge.engine';
import { resultBuilders } from './result-builder/result.engine';
import { sanitizeQuestion } from './sanitize/sanitize-question';
import { BadgeService } from 'src/badge/badge.service';
import { MockGradingService } from 'src/mock-test/mock-grading.service';
import { splitParagraphs, writingCriteriaFor } from 'src/mock-test/writing-criteria';

@Injectable()
export class AttemptService {
  // Light rate limit for the free Gemini tier: checks per question per attempt.
  private readonly writingChecks = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly studentBadgeService: BadgeService,
    private readonly grading: MockGradingService,
  ) {}

  private calculateFinalResult(attempt: any) {
    const { task, answers, score } = attempt;
    const reading = task.readingContent;
    const assessableQuestions = task.questions.filter(
      (question: any) => question.type !== 'INSTRUCTION',
    );

    const totalMaxScore = assessableQuestions.reduce((sum: number, q: any) => {
      const marks = (q.config as any)?.marks;
      return sum + (typeof marks === 'number' ? marks : 1);
    }, 0);
    const percentage = totalMaxScore > 0 ? Math.round((score / totalMaxScore) * 100) : 0;

    // 1. Get all unique criteria assigned to this test
    const requiredCriteria = [
      ...new Set(
        assessableQuestions.map((q) => q.criterion?.code).filter((code) => !!code),
      ),
    ] as string[];

    // 2. Get criteria achieved (student got the question correct)
    const achievedCriteria = [
      ...new Set(
        answers
          .filter((a) => a.isCorrect && a.question.criterion?.code)
          .map((a) => a.question.criterion.code),
      ),
    ] as string[];

    // 3. Find missing criteria
    const missingCriteria = requiredCriteria.filter(
      (c) => !achievedCriteria.includes(c),
    );

    // Check if they met all criteria (if none were required, this inherently passes criteria check)
    const allCriteriaMet =
      requiredCriteria.length > 0 ? missingCriteria.length === 0 : true;

    // Default: Score-based (for standard tasks, non-reading, or SCORE_ONLY logic)
    if (!reading || reading.passLogic === 'SCORE_ONLY') {
      const passThreshold = reading?.passMark ?? 60; // default 60%

      return {
        isPassed: percentage >= passThreshold,
        missingCriteria,
        achievedCriteria,
        requiredCriteria,
      };
    }

    let isPassed = false;

    // 4. Apply Awarding Body Logic
    switch (reading.awardingBody) {
      case 'ESB': // ESB: Criteria only (allCriteriaMet, no numerical pass mark)
        isPassed = allCriteriaMet;
        break;

      case 'ASCENTIS': // Ascentis: Both score threshold AND all criteria met
        const reachScoreAscentis = percentage >= (reading.passMark ?? 75);
        isPassed = allCriteriaMet && reachScoreAscentis;
        break;

      case 'GATEWAY': // Gateway: Marks alone
      case 'TRINITY': // Trinity: Marks alone
      default:
        isPassed = percentage >= (reading.passMark ?? 60);
        break;
    }

    return {
      isPassed,
      missingCriteria,
      achievedCriteria,
      requiredCriteria,
    };
  }

  private buildResult(attempt: any) {
    const assessableQuestions = attempt.task.questions.filter(
      (question: any) => question.type !== 'INSTRUCTION',
    );
    const totalMaxScore = assessableQuestions.reduce((sum: number, q: any) => {
      const marks = (q.config as any)?.marks;
      return sum + (typeof marks === 'number' ? marks : 1);
    }, 0);
    
    const score = attempt.score;
    const percentage = totalMaxScore > 0 ? Math.round((score / totalMaxScore) * 100) : 0;

    // 1. Prepare Exam Breakdown (Awarding Body Logic)
    // We only include this if the task is a READING task and has an awarding body assigned.
    const reading = attempt.task.readingContent;
    const examBreakdown = reading?.awardingBody
      ? {
          awardingBody: reading.awardingBody,
          passLogic: reading.passLogic,
          passMarkRequired: reading.passMark,
          // These fields were saved to the Attempt record during the processAnswer transaction
          isPassed: attempt.isPassed,
          achievedCriteria: attempt.achievedCriteria || [],
          missingCriteria: attempt.missingCriteria || [],
        }
      : null;

    // 2. Map individual question results
    const results = attempt.answers
      .filter(
        (answer: any) =>
          attempt.task.questions.find((question: any) => question.id === answer.questionId)
            ?.type !== 'INSTRUCTION',
      )
      .map((answer: any) => {
      const question = attempt.task.questions.find(
        (q: any) => q.id === answer.questionId,
      );

      // Get the specific builder for the question type
      const builder =
        resultBuilders[question.type] ??
        (() => ({
          question: question.config?.question ?? '',
          userAnswer: answer.answerData,
          correctAnswers: [],
          note: null,
        }));

      const resultData = builder(question, answer);

      return {
        questionId: answer.questionId,
        type: question.type,
        correct: answer.isCorrect,
        order: question.order,
        // Include Criterion info so UI can show "Tested Skill: Ra (Main Point)"
        criterion: question.criterion
          ? {
              code: question.criterion.code,
              description: question.criterion.description,
            }
          : null,
        ...resultData,
      };
      });

    // 3. Return the comprehensive result object
    return {
      // Basic stats
      score,
      total: totalMaxScore,
      percentage,
      status: attempt.status,

      // Logic-based pass/fail
      // If it's an exam, we use the logic pass. If it's a standard task, we use percentage >= 60%
      isPassed: reading?.awardingBody ? attempt.isPassed : percentage >= 60,

      // Metadata
      completedAt: attempt.completedAt,

      // Breakdown of awarding body rules
      examBreakdown,

      // Detailed question-by-question list
      results: results.sort((a, b) => a.order - b.order),
    };
  }

  async startOrResumeAttempt(studentId: string, scheduledTaskId: string) {
    const schedule = await this.prisma.classScheduledTask.findUnique({
      where: { id: scheduledTaskId },
      include: {
        attempts: {
          where: { studentId },
          select: { id: true, status: true },
        },
        classTask: {
          include: {
            class: {
              select: {
                students: { where: { id: studentId }, select: { id: true } },
              },
            },
          },
        },
      },
    });

    if (!schedule || !schedule.classTask.class.students.length) {
      throw new ForbiddenException('You are not enrolled in this class.');
    }

    const existingAttempt = schedule.attempts[0];
    if (existingAttempt?.status === 'COMPLETED') return existingAttempt;

    if (!schedule.isActive || (schedule.dueAt && schedule.dueAt < new Date())) {
      throw new BadRequestException('This activity is no longer accepting submissions.');
    }

    const attempt = await this.prisma.attempt.upsert({
      where: {
        studentId_scheduledTaskId: {
          studentId,
          scheduledTaskId,
        },
      },
      update: {}, // resume existing attempt
      create: {
        studentId,
        scheduledTaskId,
        taskId: schedule.classTask.taskId,
        status: 'IN_PROGRESS',
      },
    });

    return attempt;
  }
  async getAttemptState(attemptId: string, user: { sub: string, role: string }) {
    const attempt = await this.prisma.attempt.findUnique({
      where: { id: attemptId },
      include: {
        task: {
          include: {
            readingContent: true,
            grammarContent: true,
            vocabularyItems: true,
            questions: {
              orderBy: { order: 'asc' },
              include: { criterion: true },
            },
          },
        },
        scheduledTask: {
          include: {
            classTask: {
              include: {
                class: true,
              },
            },
          },
        },
        answers: true,
      },
    });

    if (!attempt) {
      throw new NotFoundException();
    }

    if (user.role === 'student' && attempt.studentId !== user.sub) {
      throw new NotFoundException();
    }

    if (user.role === 'teacher' && attempt.scheduledTask?.classTask?.class?.teacherId !== user.sub) {
      throw new NotFoundException();
    }

    const sanitizedQuestions = attempt.task.questions.map((q) =>
      sanitizeQuestion(q),
    );

    let readingContent = attempt.task.readingContent;
    if (user.role === 'student' && attempt.task.type === 'LISTENING' && readingContent) {
      try {
        const content = JSON.parse(readingContent.content);
        if (!content || typeof content !== 'object' || Array.isArray(content)) {
          throw new Error('Invalid listening content');
        }
        readingContent = {
          ...readingContent,
          content: JSON.stringify({
            ...content,
            sections: Array.isArray(content.sections)
              ? content.sections.map((section: any) => {
                  const safeSection = { ...section };
                  delete safeSection.content;
                  return safeSection;
                })
              : [],
          }),
        };
      } catch {
        readingContent = { ...readingContent, content: '{"sections":[]}' };
      }
    }

    const baseResponse = {
      ...attempt,
      task: {
        ...attempt.task,
        readingContent,
        questions: sanitizedQuestions,
      },
    };

    if (attempt.status === 'COMPLETED') {
      return {
        ...baseResponse,
        result: this.buildResult(attempt),
      };
    }

    return baseResponse;
  }

  private writingPrompt(question: any): string {
    const config = (question.config ?? {}) as any;
    return [
      String(config.question ?? question.content ?? ''),
      config.taskPoints ? `Task points:\n${config.taskPoints}` : '',
      config.sourceText
        ? `The learner is replying to this text:\n${config.sourceText}`
        : '',
      config.formFields
        ? `This is a form. Fields to fill in:\n${config.formFields}`
        : '',
      config.taskType === 'list'
        ? `This is a list task: ${config.listCount ?? 5} items were asked for.`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  async checkWriting(
    attemptId: string,
    studentId: string,
    dto: WritingCheckDto,
  ) {
    const attempt = await this.prisma.attempt.findUnique({
      where: { id: attemptId },
      include: { task: { include: { questions: true } } },
    });
    if (!attempt || attempt.studentId !== studentId)
      throw new ForbiddenException();
    if (attempt.status === 'COMPLETED')
      throw new BadRequestException('Attempt already finished');

    const question = attempt.task.questions.find(
      (item) => item.id === dto.questionId,
    );
    if (!question)
      throw new BadRequestException('Question not found in this activity');

    const config = (question.config ?? {}) as any;
    if (question.type !== 'QUESTION_ANSWER' || config.writing !== true)
      throw new BadRequestException('This question is not a writing task');

    const key = `${attemptId}:${dto.questionId}`;
    const used = this.writingChecks.get(key) ?? 0;
    if (used >= 10) {
      throw new HttpException(
        'You have checked this writing 10 times. Send it when you are ready, or try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    this.writingChecks.set(key, used + 1);
    const checks = used + 1;

    const level = (config.writingLevel ?? 'ENTRY1') as any;
    const marks = typeof config.marks === 'number' ? config.marks : 1;
    const prompt = this.writingPrompt(question);
    const text = String(dto.text ?? '');

    if (dto.finish) {
      const result = await this.grading.gradeWriting({
        level,
        prompt,
        responseText: text,
        maxMarks: marks,
      });
      return { detail: result.detail, feedback: result.feedback, checks };
    }

    if (
      dto.paragraphIndex != null &&
      writingCriteriaFor(level).mode === 'paragraph'
    ) {
      const paragraph = await this.grading.gradeParagraph({
        level,
        prompt,
        paragraph: text,
        previousParagraphs: (dto.previousParagraphs ?? []).map(String),
      });
      return { paragraph, checks };
    }

    const result = await this.grading.gradeWriting({
      level,
      prompt,
      responseText: text,
      maxMarks: marks,
    });
    return { detail: result.detail, feedback: result.feedback, checks };
  }

  async processAnswer(
    attemptId: string,
    studentId: string,
    dto: SubmitAnswerDto,
  ) {
    const attempt = await this.prisma.attempt.findUnique({
      where: { id: attemptId },
      include: {
        task: {
          include: {
            questions: {
              include: { criterion: true },
              orderBy: { order: 'asc' },
            },
            readingContent: true,
          },
        },
        answers: { include: { question: { include: { criterion: true } } } },
      },
    });

    if (!attempt || attempt.studentId !== studentId)
      throw new ForbiddenException();

    if (attempt.status === 'COMPLETED')
      throw new BadRequestException('Attempt already finished');

    const currentQuestion =
      attempt.task.questions[attempt.currentQuestionIndex];

    if (!currentQuestion) {
      throw new BadRequestException('This activity has no questions.');
    }

    if (currentQuestion.id !== dto.questionId) {
      throw new BadRequestException('Incorrect question sequence');
    }

    const questionConfig = (currentQuestion.config ?? {}) as any;
    const isInstruction = currentQuestion.type === 'INSTRUCTION';
    const isWriting =
      currentQuestion.type === 'QUESTION_ANSWER' &&
      questionConfig.writing === true;
    let isCorrect = false;
    let storedAnswer: any = dto.answerData;

    if (isWriting) {
      const text =
        typeof dto.answerData === 'string'
          ? dto.answerData
          : String(dto.answerData?.text ?? '');
      if (text.length > 6000) {
        throw new BadRequestException('This writing is too long. Please shorten it and send it again.');
      }
      const marked = await this.grading.gradeWriting({
        level: (questionConfig.writingLevel ?? 'ENTRY1') as any,
        prompt: this.writingPrompt(currentQuestion),
        responseText: text,
        maxMarks:
          typeof questionConfig.marks === 'number'
            ? questionConfig.marks
            : 1,
      });
      isCorrect =
        marked.detail.criteria.length > 0 &&
        marked.detail.criteria.every((criterion) => criterion.met);
      storedAnswer = {
        text,
        paragraphs: splitParagraphs(text),
        marking: marked.detail,
        checks: Math.max(
          Number((dto.answerData as any)?.checks) || 0,
          this.writingChecks.get(`${attemptId}:${dto.questionId}`) ?? 0,
        ),
      };
    } else if (!isInstruction) {
      // Every other type keeps the objective judging engine.
      isCorrect = judgeAnswer(
        currentQuestion.type,
        currentQuestion.config,
        dto.answerData,
      );
    }
    const isLastQuestion =
      attempt.currentQuestionIndex === attempt.task.questions.length - 1;

    const result = await this.prisma.$transaction(async (tx) => {
      // Create the answer record
      const newAnswer = await tx.studentAnswer.create({
        data: {
          attemptId,
          questionId: dto.questionId,
          answerData: isInstruction ? '' : storedAnswer,
          isCorrect,
        },
        include: { question: { include: { criterion: true } } },
      });

      // Update basic stats
      const questionMarks = isInstruction ? 0 : (newAnswer.question.config as any)?.marks;
      const marksToAward = typeof questionMarks === 'number' ? questionMarks : 1;
      const newScore = isCorrect ? attempt.score + marksToAward : attempt.score;

      // Prepare final results if finished
      let finalUpdateData: any = {
        currentQuestionIndex: isLastQuestion
          ? attempt.currentQuestionIndex
          : { increment: 1 },
        score: isCorrect ? { increment: marksToAward } : undefined,
        status: isLastQuestion ? 'COMPLETED' : 'IN_PROGRESS',
        completedAt: isLastQuestion ? new Date() : null,
      };

      if (isLastQuestion) {
        // Run the Logic Engine
        const result = this.calculateFinalResult({
          ...attempt,
          score: newScore,
          answers: [...attempt.answers, newAnswer],
        });

        finalUpdateData.isPassed = result.isPassed;
        finalUpdateData.achievedCriteria = result.achievedCriteria;
        finalUpdateData.missingCriteria = result.missingCriteria;
      }

      const updatedAttempt = await tx.attempt.update({
        where: { id: attemptId },
        data: finalUpdateData,
      });
      if (isLastQuestion) {
        const totalMaxScore = attempt.task.questions
          .filter((question: any) => question.type !== 'INSTRUCTION')
          .reduce((sum: number, q: any) => {
          const m = (q.config as any)?.marks;
          return sum + (typeof m === 'number' ? m : 1);
        }, 0);

        const percentage =
          totalMaxScore > 0
            ? Math.round((newScore / totalMaxScore) * 100)
            : 0;

        const xpPerQuestion = attempt.task.xpPerQuestion ?? 5;
        const xpEarned = newScore * xpPerQuestion;

        // Update attempt analytics
        await tx.attempt.update({
          where: { id: attemptId },
          data: {
            xpEarned,
            percentage,
          },
        });

        // Update Student XP
        await tx.studentProfile.update({
          where: { userId: studentId },
          data: {
            totalXp: { increment: xpEarned },
          },
        });

        // Update Skill Progress
        const skill = attempt.task.type;

        const progress = await tx.studentSkillProgress.findUnique({
          where: {
            studentId_skill: {
              studentId,
              skill,
            },
          },
        });

        if (!progress) {
          await tx.studentSkillProgress.create({
            data: {
              studentId,
              skill,
              totalTasks: 1,
              completedTasks: 1,
              totalScore: percentage,
              avgScore: percentage,
            },
          });
        } else {
          const newTotalTasks = progress.totalTasks + 1;
          const newCompleted = progress.completedTasks + 1;
          const newTotalScore = progress.totalScore + percentage;
          const newAvg = newTotalScore / newCompleted;

          await tx.studentSkillProgress.update({
            where: {
              studentId_skill: {
                studentId,
                skill,
              },
            },
            data: {
              totalTasks: newTotalTasks,
              completedTasks: newCompleted,
              totalScore: newTotalScore,
              avgScore: newAvg,
            },
          });
        }

        // Create Activity
        await tx.studentActivity.create({
          data: {
            studentId,
            type: 'TASK_COMPLETED',
            scheduledTaskId: attempt.scheduledTaskId,
            attemptId: attemptId,
            xpEarned,
            message: `Completed ${attempt.task.title}`,
          },
        });

        // Update Monthly Stats
        const now = new Date();
        const month = now.getMonth() + 1;
        const year = now.getFullYear();

        const stats = await tx.studentMonthlyStats.findUnique({
          where: {
            studentId_month_year: {
              studentId,
              month,
              year,
            },
          },
        });

        if (!stats) {
          await tx.studentMonthlyStats.create({
            data: {
              studentId,
              month,
              year,
              completedTasks: 1,
              xpEarned,
              overallScoreAvg: percentage,
            },
          });
        } else {
          const newTasks = stats.completedTasks + 1;
          const newXp = stats.xpEarned + xpEarned;

          await tx.studentMonthlyStats.update({
            where: {
              studentId_month_year: {
                studentId,
                month,
                year,
              },
            },
            data: {
              completedTasks: newTasks,
              xpEarned: newXp,
            },
          });
        }
      }

      return { isCorrect, isLastQuestion, status: updatedAttempt.status };
    });
    if (result.isLastQuestion) {
      const earnedBadges =
        await this.studentBadgeService.checkAndAwardBadges(studentId);

      return {
        ...result,
        earnedBadges,
      };
    }

    return result;
  }
}
