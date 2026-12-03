import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { GlobalRole } from '@smart-lms/shared';
import { RedisService } from '../../common';
import { PrismaService } from '../../prisma';
import {
  ContextualThreadNodeDto,
  CreateContextualThreadDto,
  ModerateContextualThreadDto,
  ThreadQueryFilterDto,
} from './dto/threads.dto';

@Injectable()
export class ThreadsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
  ) {}

  async listThreadsTree(
    sectionId: string,
    query: ThreadQueryFilterDto,
  ): Promise<ContextualThreadNodeDto[]> {
    const allRows = await this.prisma.contextualThread.findMany({
      where: {
        sectionId,
        ...(query.lessonId ? { lessonId: query.lessonId } : {}),
        ...(query.assignmentId ? { assignmentId: query.assignmentId } : {}),
      },
      include: {
        author: {
          select: {
            id: true,
            fullName: true,
            role: true,
          },
        },
      },
      orderBy: [{ createdAt: 'asc' }],
    });

    const nodeMap = new Map<string, ContextualThreadNodeDto>();
    const rootNodes: ContextualThreadNodeDto[] = [];

    for (const row of allRows) {
      nodeMap.set(row.id, {
        id: row.id,
        sectionId: row.sectionId,
        lessonId: row.lessonId,
        assignmentId: row.assignmentId,
        parentId: row.parentId,
        author: {
          id: row.author.id,
          fullName: row.author.fullName,
          role: row.author.role as GlobalRole,
        },
        title: row.title,
        bodyMarkdown: row.bodyMarkdown,
        isInstructorEndorsed: row.isInstructorEndorsed,
        isResolved: row.isResolved,
        isPinned: row.isPinned,
        upvotesCount: row.upvotesCount,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        replies: [],
      });
    }

    for (const node of nodeMap.values()) {
      if (node.parentId && nodeMap.has(node.parentId)) {
        nodeMap.get(node.parentId)!.replies.push(node);
      } else {
        rootNodes.push(node);
      }
    }

    rootNodes.sort((a, b) => {
      if (a.isPinned !== b.isPinned) {
        return a.isPinned ? -1 : 1;
      }
      return b.createdAt.localeCompare(a.createdAt);
    });

    return rootNodes;
  }

  async createThreadOrReply(
    sectionId: string,
    authorId: string,
    dto: CreateContextualThreadDto,
  ): Promise<ContextualThreadNodeDto> {
    let resolvedLessonId = dto.lessonId ?? null;
    let resolvedAssignmentId = dto.assignmentId ?? null;

    if (dto.parentId) {
      const parent = await this.prisma.contextualThread.findUnique({
        where: { id: dto.parentId },
        select: {
          id: true,
          sectionId: true,
          lessonId: true,
          assignmentId: true,
        },
      });
      if (!parent || parent.sectionId !== sectionId) {
        throw new NotFoundException('PARENT_THREAD_NOT_FOUND_IN_SECTION');
      }
      resolvedLessonId = resolvedLessonId ?? parent.lessonId;
      resolvedAssignmentId = resolvedAssignmentId ?? parent.assignmentId;
    }

    if (resolvedLessonId) {
      const lesson = await this.prisma.lesson.findUnique({
        where: { id: resolvedLessonId },
        select: { module: { select: { sectionId: true } } },
      });
      if (!lesson || lesson.module.sectionId !== sectionId) {
        throw new BadRequestException('LESSON_NOT_IN_SECTION');
      }
    }

    if (resolvedAssignmentId) {
      const asgn = await this.prisma.assignment.findUnique({
        where: { id: resolvedAssignmentId },
        select: { sectionId: true },
      });
      if (!asgn || asgn.sectionId !== sectionId) {
        throw new BadRequestException('ASSIGNMENT_NOT_IN_SECTION');
      }
    }

    const created = await this.prisma.contextualThread.create({
      data: {
        sectionId,
        lessonId: resolvedLessonId,
        assignmentId: resolvedAssignmentId,
        parentId: dto.parentId ?? null,
        authorId,
        title: dto.title?.trim() ?? null,
        bodyMarkdown: dto.bodyMarkdown.trim(),
      },
      include: {
        author: {
          select: {
            id: true,
            fullName: true,
            role: true,
          },
        },
      },
    });

    await this.redisService.set(`ctx:map:threadId:${created.id}`, sectionId, 600);

    return {
      id: created.id,
      sectionId: created.sectionId,
      lessonId: created.lessonId,
      assignmentId: created.assignmentId,
      parentId: created.parentId,
      author: {
        id: created.author.id,
        fullName: created.author.fullName,
        role: created.author.role as GlobalRole,
      },
      title: created.title,
      bodyMarkdown: created.bodyMarkdown,
      isInstructorEndorsed: created.isInstructorEndorsed,
      isResolved: created.isResolved,
      isPinned: created.isPinned,
      upvotesCount: created.upvotesCount,
      createdAt: created.createdAt.toISOString(),
      updatedAt: created.updatedAt.toISOString(),
      replies: [],
    };
  }

  async moderateThread(
    sectionId: string,
    threadId: string,
    dto: ModerateContextualThreadDto,
  ): Promise<ContextualThreadNodeDto> {
    const existing = await this.prisma.contextualThread.findUnique({
      where: { id: threadId },
      select: { id: true, sectionId: true },
    });

    if (!existing || existing.sectionId !== sectionId) {
      throw new NotFoundException('THREAD_NOT_FOUND_IN_SECTION');
    }

    const updated = await this.prisma.contextualThread.update({
      where: { id: threadId },
      data: {
        ...(dto.isInstructorEndorsed !== undefined
          ? { isInstructorEndorsed: dto.isInstructorEndorsed }
          : {}),
        ...(dto.isResolved !== undefined ? { isResolved: dto.isResolved } : {}),
        ...(dto.isPinned !== undefined ? { isPinned: dto.isPinned } : {}),
      },
      include: {
        author: {
          select: {
            id: true,
            fullName: true,
            role: true,
          },
        },
      },
    });

    return {
      id: updated.id,
      sectionId: updated.sectionId,
      lessonId: updated.lessonId,
      assignmentId: updated.assignmentId,
      parentId: updated.parentId,
      author: {
        id: updated.author.id,
        fullName: updated.author.fullName,
        role: updated.author.role as GlobalRole,
      },
      title: updated.title,
      bodyMarkdown: updated.bodyMarkdown,
      isInstructorEndorsed: updated.isInstructorEndorsed,
      isResolved: updated.isResolved,
      isPinned: updated.isPinned,
      upvotesCount: updated.upvotesCount,
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
      replies: [],
    };
  }
}
