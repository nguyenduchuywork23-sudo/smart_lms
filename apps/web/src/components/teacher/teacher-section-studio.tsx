'use client';

import * as React from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  Activity,
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Download,
  ExternalLink,
  FileCheck2,
  GitBranch,
  GraduationCap,
  Layers,
  ListChecks,
  Lock,
  MessageSquare,
  Plus,
  RefreshCw,
  Scale,
  ShieldAlert,
  Shuffle,
  TicketCheck,
  Trash2,
  UploadCloud,
  Users,
} from 'lucide-react';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest, ClientApiError } from '@/lib/api-client';
import { computeBlobSha256Hex, uploadToMinioPresignedUrl } from '@/lib/sha256-client';
import { toNullableNumber, toNullableString } from '@/lib/curriculum-helpers';
import { formatDateTime } from '@/lib/utils';
import { useToast } from '@/components/ui/toast-provider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  SheetContent,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ContextualForumPanel } from '@/components/shared/ContextualForumPanel';
import { InlineSubmissionGrader } from './InlineSubmissionGrader';
import { IntegrityReportPanel } from './IntegrityReportPanel';

const createModuleSchema = z.object({
  title: z.string().min(2, 'Module title must have at least 2 characters'),
  description: z.string().optional(),
  isPublished: z.boolean().default(true),
});
type CreateModuleFormValues = z.infer<typeof createModuleSchema>;

const createAssignmentSchema = z.object({
  title: z.string().min(3, 'Assignment title is required'),
  instructionsMarkdown: z.string().min(5, 'Instructions are required'),
  submissionMode: z.enum(['RICH_TEXT', 'FILE_UPLOAD', 'MEDIA_RECORD', 'GITEA_REPO']),
  moduleId: z.string().optional(),
  maxScore: z.coerce.number().min(1).max(1000).default(100),
  weightPercent: z.coerce.number().min(0).max(100).default(20),
  maxAttempts: z.coerce.number().int().min(1).max(50).default(5),
  latePenaltyPerDayPercent: z.coerce.number().min(0).max(100).default(10),
  maxLatePenaltyPercent: z.coerce.number().min(0).max(100).default(50),
  availableFromOffsetHours: z.coerce.number().default(-1),
  dueInHours: z.coerce.number().default(72),
  hardCutoffInHours: z.coerce.number().default(168),
  allowedMimeTypesCsv: z.string().default('application/pdf,text/plain,audio/webm,video/webm'),
  maxFileSizeMb: z.coerce.number().min(1).max(500).default(50),
  giteaTemplateOwner: z.string().default('lms-templates'),
  giteaTemplateRepo: z.string().default('cs301-starter'),
  autogradeCommand: z.string().default('node test.js'),
  peerReviewEnabled: z.boolean().default(false),
  proctoringEnabled: z.boolean().default(false),
  isPublished: z.boolean().default(true),
});
type CreateAssignmentFormValues = z.infer<typeof createAssignmentSchema>;

interface QuizBuilderQuestionDraft {
  id: string;
  prompt: string;
  points: number;
  optionA: string;
  optionB: string;
  optionC: string;
  correctKey: 'opt-a' | 'opt-b' | 'opt-c';
}

interface RubricCriterionDraft {
  title: string;
  description: string;
  maxPoints: number;
}

export interface TeacherSectionStudioProps {
  sectionId: string;
  initialTree: ApiSchemas['CurriculumTreeResponseDto'];
  initialAssignments: ApiSchemas['AssignmentResponseDto'][];
  initialAttendance: ApiSchemas['SectionAttendanceMatrixResponseDto'] | null;
  initialTickets: ApiSchemas['TicketItemResponseDto'][];
  initialGradebook?: ApiSchemas['SectionGradebookResponseDto'] | null;
}

export function TeacherSectionStudio({
  sectionId,
  initialTree,
  initialAssignments,
  initialAttendance,
  initialTickets,
  initialGradebook = null,
}: TeacherSectionStudioProps): React.ReactElement {
  const { pushToast } = useToast();

  const [tree, setTree] = React.useState<ApiSchemas['CurriculumTreeResponseDto']>(initialTree);
  const [assignments, setAssignments] =
    React.useState<ApiSchemas['AssignmentResponseDto'][]>(initialAssignments);
  const [attendance, setAttendance] =
    React.useState<ApiSchemas['SectionAttendanceMatrixResponseDto'] | null>(initialAttendance);
  const [tickets, setTickets] =
    React.useState<ApiSchemas['TicketItemResponseDto'][]>(initialTickets);
  const [gradebook, setGradebook] =
    React.useState<ApiSchemas['SectionGradebookResponseDto'] | null>(initialGradebook);

  // Lesson Creation Dialog state
  const [lessonTargetModuleId, setLessonTargetModuleId] = React.useState<string | null>(null);
  const [lessonTitle, setLessonTitle] = React.useState('');
  const [lessonType, setLessonType] = React.useState<
    'VIDEO' | 'DOCUMENT_PDF' | 'MARKDOWN' | 'QUIZ'
  >('VIDEO');
  const [lessonMarkdown, setLessonMarkdown] = React.useState(
    '## Lecture Notes\n\nKey distributed invariants and fault-tolerance proofs.',
  );
  const [lessonMinioKey, setLessonMinioKey] = React.useState('');
  const [lessonDurationSec, setLessonDurationSec] = React.useState<number>(60);
  const [lessonRequiredWatchPct, setLessonRequiredWatchPct] = React.useState<number>(85);
  const [lessonMinPassScore, setLessonMinPassScore] = React.useState<number>(80);
  const [lessonProctoringEnabled, setLessonProctoringEnabled] = React.useState<boolean>(false);
  const [lessonPublished, setLessonPublished] = React.useState<boolean>(true);
  const [lessonUploadProgress, setLessonUploadProgress] = React.useState<number | null>(null);
  const [isSavingLesson, setIsSavingLesson] = React.useState<boolean>(false);
  const [quizQuestions, setQuizQuestions] = React.useState<QuizBuilderQuestionDraft[]>([
    {
      id: 'q1',
      prompt: 'Which condition guarantees Raft election safety across leader transitions?',
      points: 100,
      optionA: 'Candidate log is at least as up-to-date as a majority quorum',
      optionB: 'Any node with lowest latency wins immediately',
      optionC: 'Followers clear uncommitted logs before voting',
      correctKey: 'opt-a',
    },
  ]);

  // Conditional Unlock Rule Drawer state
  const [unlockDrawerOpen, setUnlockDrawerOpen] = React.useState(false);
  const [ruleTargetType, setRuleTargetType] = React.useState<
    'LESSON' | 'MODULE' | 'ASSIGNMENT'
  >('LESSON');
  const [ruleTargetId, setRuleTargetId] = React.useState<string>('');
  const [ruleOperator, setRuleOperator] = React.useState<'AND' | 'OR'>('AND');
  const [cond1LessonId, setCond1LessonId] = React.useState<string>('');
  const [cond1WatchPct, setCond1WatchPct] = React.useState<string>('85');
  const [cond1QuizScore, setCond1QuizScore] = React.useState<string>('');
  const [enableSecondCondition, setEnableSecondCondition] = React.useState<boolean>(false);
  const [cond2LessonId, setCond2LessonId] = React.useState<string>('');
  const [cond2WatchPct, setCond2WatchPct] = React.useState<string>('');
  const [cond2QuizScore, setCond2QuizScore] = React.useState<string>('80');
  const [dagCycleError, setDagCycleError] = React.useState<string | null>(null);
  const [isSavingRule, setIsSavingRule] = React.useState<boolean>(false);

  // Rubric Matrix Modal state
  const [rubricAssignment, setRubricAssignment] =
    React.useState<ApiSchemas['AssignmentResponseDto'] | null>(null);
  const [rubricTitle, setRubricTitle] = React.useState('Evaluation Rubric');
  const [rubricCriteria, setRubricCriteria] = React.useState<RubricCriterionDraft[]>([
    {
      title: 'Correctness & Safety Invariants',
      description: 'Passes edge-case tests and adheres to formal specification.',
      maxPoints: 60,
    },
    {
      title: 'Architecture & Code Clarity',
      description: 'Modular design, clean abstractions, and thorough documentation.',
      maxPoints: 40,
    },
  ]);
  const [rubricError, setRubricError] = React.useState<string | null>(null);
  const [isSavingRubric, setIsSavingRubric] = React.useState<boolean>(false);

  // Assignment Submissions & Split-Screen Grader Dialog state
  const [inspectedAssignment, setInspectedAssignment] =
    React.useState<ApiSchemas['AssignmentResponseDto'] | null>(null);
  const [assignmentSubmissions, setAssignmentSubmissions] = React.useState<
    ApiSchemas['SubmissionListRowDto'][]
  >([]);
  const [isLoadingSubmissions, setIsLoadingSubmissions] = React.useState(false);
  const [gradingSubmissionId, setGradingSubmissionId] = React.useState<string | null>(null);

  // Ticket Review inputs per ticket
  const [ticketNotes, setTicketNotes] = React.useState<Record<string, string>>({});
  const [ticketAdjustedScores, setTicketAdjustedScores] = React.useState<
    Record<string, string>
  >({});

  const moduleForm = useForm<CreateModuleFormValues>({
    resolver: zodResolver(createModuleSchema),
    defaultValues: {
      title: '',
      description: '',
      isPublished: true,
    },
  });

  const assignmentForm = useForm<CreateAssignmentFormValues>({
    resolver: zodResolver(createAssignmentSchema),
    defaultValues: {
      title: '',
      instructionsMarkdown:
        '## Deliverables\nComplete the implementation and verify all test cases.',
      submissionMode: 'RICH_TEXT',
      moduleId: '',
      maxScore: 100,
      weightPercent: 20,
      maxAttempts: 5,
      latePenaltyPerDayPercent: 10,
      maxLatePenaltyPercent: 50,
      availableFromOffsetHours: -1,
      dueInHours: 72,
      hardCutoffInHours: 168,
      allowedMimeTypesCsv: 'application/pdf,text/plain,audio/webm,video/webm',
      maxFileSizeMb: 50,
      giteaTemplateOwner: 'lms-templates',
      giteaTemplateRepo: 'cs301-starter',
      autogradeCommand: 'node test.js',
      peerReviewEnabled: false,
      proctoringEnabled: false,
      isPublished: true,
    },
  });

  const selectedMode = assignmentForm.watch('submissionMode');

  const allLessons = React.useMemo(
    () =>
      tree.modules.flatMap((mod) =>
        mod.lessons.map((lesson) => ({
          ...lesson,
          moduleTitle: mod.title,
        })),
      ),
    [tree.modules],
  );

  const refreshCurriculumAndAssignments = React.useCallback(async (): Promise<void> => {
    const [nextTree, nextAssignments] = await Promise.all([
      apiClientRequest<ApiSchemas['CurriculumTreeResponseDto']>(
        `/sections/${sectionId}/curriculum`,
      ),
      apiClientRequest<ApiSchemas['AssignmentResponseDto'][]>(
        `/sections/${sectionId}/assignments`,
      ),
    ]);
    setTree(nextTree);
    setAssignments(nextAssignments);
  }, [sectionId]);

  const refreshGradebook = React.useCallback(async (): Promise<void> => {
    const gb = await apiClientRequest<ApiSchemas['SectionGradebookResponseDto']>(
      `/sections/${sectionId}/gradebook?format=csv`,
    );
    setGradebook(gb);
  }, [sectionId]);

  const refreshTickets = React.useCallback(async (): Promise<void> => {
    const list = await apiClientRequest<ApiSchemas['TicketItemResponseDto'][]>(
      `/sections/${sectionId}/tickets`,
    );
    setTickets(list);
  }, [sectionId]);

  const refreshAttendanceMatrix = React.useCallback(async (): Promise<void> => {
    try {
      const nextMatrix = await apiClientRequest<
        ApiSchemas['SectionAttendanceMatrixResponseDto']
      >(`/sections/${sectionId}/telemetry/attendance`);
      setAttendance(nextMatrix);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to refresh telemetry';
      pushToast({ title: 'Telemetry Error', description: message, variant: 'destructive' });
    }
  }, [pushToast, sectionId]);

  const handleCreateModule = moduleForm.handleSubmit(async (values) => {
    try {
      await apiClientRequest<ApiSchemas['ModuleResponseDto']>(
        `/sections/${sectionId}/modules`,
        {
          method: 'POST',
          body: {
            title: values.title,
            description: values.description || undefined,
            orderIndex: tree.modules.length,
            isPublished: values.isPublished,
          },
        },
      );
      moduleForm.reset({ title: '', description: '', isPublished: true });
      await refreshCurriculumAndAssignments();
      pushToast({
        title: 'Module Created',
        description: `"${values.title}" added to curriculum tree.`,
        variant: 'success',
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Could not create module';
      pushToast({ title: 'Create Module Failed', description: msg, variant: 'destructive' });
    }
  });

  const handleToggleModulePublish = async (
    moduleId: string,
    currentPublished: boolean,
  ): Promise<void> => {
    await apiClientRequest(`/sections/${sectionId}/modules/${moduleId}`, {
      method: 'PATCH',
      body: { isPublished: !currentPublished },
    });
    await refreshCurriculumAndAssignments();
  };

  const handleToggleLessonPublish = async (
    lessonId: string,
    currentPublished: boolean,
  ): Promise<void> => {
    await apiClientRequest(`/sections/${sectionId}/lessons/${lessonId}`, {
      method: 'PATCH',
      body: { isPublished: !currentPublished },
    });
    await refreshCurriculumAndAssignments();
  };

  const handleCurriculumMediaSelect = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ): Promise<void> => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      setLessonUploadProgress(1);
      const sha256Hex = await computeBlobSha256Hex(file);
      const fallbackMime =
        lessonType === 'DOCUMENT_PDF' ? 'application/pdf' : 'video/mp4';
      const mimeType = file.type || fallbackMime;

      const presigned = await apiClientRequest<ApiSchemas['PresignUploadResponseDto']>(
        '/storage/presign-upload',
        {
          method: 'POST',
          body: {
            context: 'CURRICULUM',
            sectionId,
            fileName: file.name,
            mimeType,
            fileSize: file.size,
            sha256: sha256Hex,
          },
        },
      );

      await uploadToMinioPresignedUrl({
        uploadUrl: presigned.uploadUrl,
        blob: file,
        mimeType,
        sha256Hex,
        onProgress: (pct) => setLessonUploadProgress(pct),
      });

      setLessonMinioKey(presigned.minioKey);
      pushToast({
        title: 'Media Uploaded to MinIO',
        description: `Stored key: ${presigned.minioKey}`,
        variant: 'success',
      });
    } catch (err: unknown) {
      setLessonUploadProgress(null);
      const msg = err instanceof Error ? err.message : 'Direct S3 upload failed';
      pushToast({ title: 'Media Upload Failed', description: msg, variant: 'destructive' });
    }
  };

  const handleCreateLesson = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!lessonTargetModuleId || !lessonTitle.trim()) return;

    setIsSavingLesson(true);
    try {
      const targetMod = tree.modules.find((m) => m.id === lessonTargetModuleId);
      const nextOrder = targetMod ? targetMod.lessons.length : 0;

      const payload: Record<string, unknown> = {
        title: lessonTitle.trim(),
        type: lessonType,
        orderIndex: nextOrder,
        isPublished: lessonPublished,
        requiredWatchPercent: lessonRequiredWatchPct,
      };

      if (lessonType === 'MARKDOWN') {
        payload.contentMarkdown = lessonMarkdown;
      } else if (lessonType === 'VIDEO') {
        if (lessonMinioKey.trim()) payload.minioObjectKey = lessonMinioKey.trim();
        payload.mediaDurationSec = lessonDurationSec;
      } else if (lessonType === 'DOCUMENT_PDF') {
        if (lessonMinioKey.trim()) payload.minioObjectKey = lessonMinioKey.trim();
      } else if (lessonType === 'QUIZ') {
        payload.minPassScore = lessonMinPassScore;
        payload.quizSchemaJson = {
          timeLimitSec: 900,
          proctoringEnabled: lessonProctoringEnabled,
          questions: quizQuestions.map((q) => ({
            id: q.id,
            prompt: q.prompt,
            points: q.points,
            options: [
              { id: 'opt-a', text: q.optionA },
              { id: 'opt-b', text: q.optionB },
              { id: 'opt-c', text: q.optionC },
            ],
            correctOptionIds: [q.correctKey],
          })),
        };
      }

      await apiClientRequest<ApiSchemas['LessonResponseDto']>(
        `/sections/${sectionId}/modules/${lessonTargetModuleId}/lessons`,
        {
          method: 'POST',
          body: payload,
        },
      );

      setLessonTargetModuleId(null);
      setLessonTitle('');
      setLessonMinioKey('');
      setLessonUploadProgress(null);
      setLessonProctoringEnabled(false);
      await refreshCurriculumAndAssignments();
      pushToast({
        title: 'Lesson Created',
        description: `"${lessonTitle.trim()}" (${lessonType}) added.`,
        variant: 'success',
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to create lesson';
      pushToast({ title: 'Create Lesson Failed', description: msg, variant: 'destructive' });
    } finally {
      setIsSavingLesson(false);
    }
  };

  const handleCreateUnlockRule = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setDagCycleError(null);
    if (!ruleTargetId || !cond1LessonId) {
      setDagCycleError('Please select both a target item and at least one prerequisite lesson.');
      return;
    }

    setIsSavingRule(true);
    try {
      const conditions: Array<{
        sourceLessonId: string;
        minWatchPercent?: number;
        minQuizScore?: number;
      }> = [
        {
          sourceLessonId: cond1LessonId,
          ...(cond1WatchPct.trim() !== '' ? { minWatchPercent: Number(cond1WatchPct) } : {}),
          ...(cond1QuizScore.trim() !== '' ? { minQuizScore: Number(cond1QuizScore) } : {}),
        },
      ];

      if (enableSecondCondition && cond2LessonId) {
        conditions.push({
          sourceLessonId: cond2LessonId,
          ...(cond2WatchPct.trim() !== '' ? { minWatchPercent: Number(cond2WatchPct) } : {}),
          ...(cond2QuizScore.trim() !== '' ? { minQuizScore: Number(cond2QuizScore) } : {}),
        });
      }

      const body: Record<string, unknown> = {
        targetType: ruleTargetType,
        ruleOperator,
        sourceLessonId: cond1LessonId,
        ...(cond1WatchPct.trim() !== '' ? { minWatchPercent: Number(cond1WatchPct) } : {}),
        ...(cond1QuizScore.trim() !== '' ? { minQuizScore: Number(cond1QuizScore) } : {}),
        conditionsJson: conditions,
      };

      if (ruleTargetType === 'LESSON') body.targetLessonId = ruleTargetId;
      if (ruleTargetType === 'MODULE') body.targetModuleId = ruleTargetId;
      if (ruleTargetType === 'ASSIGNMENT') body.targetAssignmentId = ruleTargetId;

      await apiClientRequest<ApiSchemas['UnlockRuleResponseDto']>(
        `/sections/${sectionId}/unlock-rules`,
        {
          method: 'POST',
          body,
        },
      );

      setUnlockDrawerOpen(false);
      await refreshCurriculumAndAssignments();
      pushToast({
        title: 'Prerequisite Rule Saved',
        description: 'DAG cycle check passed and conditional unlock rule is active.',
        variant: 'success',
      });
    } catch (err: unknown) {
      if (err instanceof ClientApiError) {
        setDagCycleError(`${err.errorCode}: ${err.message}`);
      } else {
        setDagCycleError(err instanceof Error ? err.message : 'Rule validation failed');
      }
    } finally {
      setIsSavingRule(false);
    }
  };

  const handleDeleteUnlockRule = async (ruleId: string): Promise<void> => {
    await apiClientRequest(`/sections/${sectionId}/unlock-rules/${ruleId}`, {
      method: 'DELETE',
    });
    await refreshCurriculumAndAssignments();
  };

  const handleCreateAssignment = assignmentForm.handleSubmit(async (values) => {
    try {
      const now = Date.now();
      const availableFrom = new Date(
        now + values.availableFromOffsetHours * 3600_000,
      ).toISOString();
      const dueDate = new Date(now + values.dueInHours * 3600_000).toISOString();
      const hardCutOffDate = new Date(
        now + values.hardCutoffInHours * 3600_000,
      ).toISOString();

      const allowedMimeTypes = values.allowedMimeTypesCsv
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const body: Record<string, unknown> = {
        title: values.title,
        instructionsMarkdown: values.instructionsMarkdown,
        submissionMode: values.submissionMode,
        ...(values.moduleId ? { moduleId: values.moduleId } : {}),
        maxScore: values.maxScore,
        weightPercent: values.weightPercent,
        maxAttempts: values.maxAttempts,
        availableFrom,
        dueDate,
        hardCutOffDate,
        latePenaltyPerDayPercent: values.latePenaltyPerDayPercent,
        maxLatePenaltyPercent: values.maxLatePenaltyPercent,
        allowedMimeTypes:
          allowedMimeTypes.length > 0 ? allowedMimeTypes : ['application/pdf'],
        maxFileSizeMb: values.maxFileSizeMb,
        peerReviewEnabled: values.peerReviewEnabled,
        peerReviewsPerStudent: 1,
        proctoringEnabled: values.proctoringEnabled,
        isPublished: values.isPublished,
      };

      if (values.submissionMode === 'GITEA_REPO') {
        body.giteaTemplateOwner = values.giteaTemplateOwner.trim() || 'lms-templates';
        body.giteaTemplateRepo = values.giteaTemplateRepo.trim() || 'cs301-starter';
        const cmdParts = values.autogradeCommand
          .trim()
          .split(/\s+/)
          .filter(Boolean);
        body.autogradeConfigJson = {
          testCommand: cmdParts.length > 0 ? cmdParts : ['node', 'test.js'],
          timeoutSec: 30,
        };
      }

      await apiClientRequest<ApiSchemas['AssignmentResponseDto']>(
        `/sections/${sectionId}/assignments`,
        {
          method: 'POST',
          body,
        },
      );

      assignmentForm.reset({
        ...values,
        title: '',
      });
      await refreshCurriculumAndAssignments();
      await refreshGradebook();
      pushToast({
        title: 'Assignment Published',
        description: `"${values.title}" (${values.submissionMode}) created.`,
        variant: 'success',
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to create assignment';
      pushToast({ title: 'Create Assignment Failed', description: msg, variant: 'destructive' });
    }
  });

  const handleDispatchPeerReviews = async (
    asgn: ApiSchemas['AssignmentResponseDto'],
  ): Promise<void> => {
    try {
      const res = await apiClientRequest<ApiSchemas['DispatchPeerReviewsResponseDto']>(
        `/sections/${sectionId}/assignments/${asgn.id}/peer-reviews/dispatch`,
        {
          method: 'POST',
          body: { reviewsPerStudent: 1 },
        },
      );
      pushToast({
        title: 'Double-Blind Peer Reviews Dispatched',
        description: `${res.totalActiveAssignmentsCount} anonymized Reviewer #XXXX pairings active.`,
        variant: 'success',
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Peer review dispatch failed';
      pushToast({ title: 'Dispatch Error', description: msg, variant: 'destructive' });
    }
  };

  const openRubricBuilder = (asgn: ApiSchemas['AssignmentResponseDto']): void => {
    setRubricError(null);
    setRubricAssignment(asgn);
    if (asgn.rubric) {
      setRubricTitle(asgn.rubric.title);
      setRubricCriteria(
        asgn.rubric.criteria.map((c) => ({
          title: c.title,
          description: toNullableString(c.description) ?? '',
          maxPoints: c.maxPoints,
        })),
      );
    } else {
      const half = Math.floor(asgn.maxScore / 2);
      setRubricTitle(`${asgn.title} Rubric`);
      setRubricCriteria([
        {
          title: 'Technical Accuracy & Completeness',
          description: 'Core specification requirements satisfied.',
          maxPoints: half,
        },
        {
          title: 'Verification & Quality',
          description: 'Edge-case rigor, clarity, and documentation.',
          maxPoints: asgn.maxScore - half,
        },
      ]);
    }
  };

  const rubricPointsSum = rubricCriteria.reduce(
    (acc, item) => acc + (Number.isFinite(item.maxPoints) ? item.maxPoints : 0),
    0,
  );

  const handleSaveRubric = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!rubricAssignment) return;
    setRubricError(null);
    setIsSavingRubric(true);

    try {
      await apiClientRequest<ApiSchemas['RubricResponseDto']>(
        `/sections/${sectionId}/assignments/${rubricAssignment.id}/rubric`,
        {
          method: 'PUT',
          body: {
            title: rubricTitle.trim() || `${rubricAssignment.title} Rubric`,
            criteria: rubricCriteria.map((c, idx) => ({
              title: c.title,
              description: c.description || undefined,
              maxPoints: Number(c.maxPoints),
              orderIndex: idx,
              levels: [
                {
                  id: `lvl-${idx}-full`,
                  label: 'Exemplary',
                  points: Number(c.maxPoints),
                  description: 'Meets all mastery standards',
                },
                {
                  id: `lvl-${idx}-partial`,
                  label: 'Developing',
                  points: Math.round(Number(c.maxPoints) * 0.5),
                  description: 'Partial mastery with minor gaps',
                },
                {
                  id: `lvl-${idx}-none`,
                  label: 'Incomplete',
                  points: 0,
                  description: 'Missing or non-functional',
                },
              ],
            })),
          },
        },
      );

      setRubricAssignment(null);
      await refreshCurriculumAndAssignments();
      pushToast({
        title: 'Weighted Rubric Saved',
        description: `Criteria sum verified (${rubricPointsSum} / ${rubricAssignment.maxScore} pts).`,
        variant: 'success',
      });
    } catch (err: unknown) {
      if (err instanceof ClientApiError) {
        setRubricError(`${err.errorCode}: ${err.message}`);
      } else {
        setRubricError(err instanceof Error ? err.message : 'Could not save rubric');
      }
    } finally {
      setIsSavingRubric(false);
    }
  };

  const handleInspectSubmissions = async (
    asgn: ApiSchemas['AssignmentResponseDto'],
  ): Promise<void> => {
    setInspectedAssignment(asgn);
    setGradingSubmissionId(null);
    setIsLoadingSubmissions(true);
    try {
      const rows = await apiClientRequest<ApiSchemas['SubmissionListRowDto'][]>(
        `/sections/${sectionId}/assignments/${asgn.id}/submissions`,
      );
      setAssignmentSubmissions(rows);
    } finally {
      setIsLoadingSubmissions(false);
    }
  };

  const handleReviewTicket = async (
    ticketId: string,
    status: 'APPROVED' | 'REJECTED' | 'ESCALATED_ADMIN',
  ): Promise<void> => {
    try {
      const note =
        ticketNotes[ticketId]?.trim() ||
        `Reviewed by instructor with decision: ${status}`;
      const rawAdjusted = ticketAdjustedScores[ticketId]?.trim();
      const body: Record<string, unknown> = {
        status,
        resolutionNote: note,
        ...(rawAdjusted && Number.isFinite(Number(rawAdjusted))
          ? { adjustedScore: Number(rawAdjusted) }
          : {}),
      };

      await apiClientRequest<ApiSchemas['TicketItemResponseDto']>(
        `/sections/${sectionId}/tickets/${ticketId}/review`,
        {
          method: 'PATCH',
          body,
        },
      );
      await refreshTickets();
      await refreshGradebook();
      pushToast({
        title: `Ticket ${status}`,
        description: 'Transactional effectiveDueDate / GradeRecord & AuditLog updated.',
        variant: 'success',
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Ticket review failed';
      pushToast({ title: 'Ticket Review Error', description: msg, variant: 'destructive' });
    }
  };

  const handleExportGradebookCsv = async (): Promise<void> => {
    const gb = await apiClientRequest<ApiSchemas['SectionGradebookResponseDto']>(
      `/sections/${sectionId}/gradebook?format=csv`,
    );
    setGradebook(gb);
    const csvStr = toNullableString(gb.csv) ?? 'student,email,finalScore\n';
    const blob = new Blob([csvStr], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${tree.sectionCode}-gradebook.csv`;
    a.click();
    URL.revokeObjectURL(url);
    pushToast({ title: 'Gradebook CSV Exported', variant: 'success' });
  };

  const resolveRuleTargetLabel = (rule: ApiSchemas['UnlockRuleResponseDto']): string => {
    const tLesson = toNullableString(rule.targetLessonId);
    const tMod = toNullableString(rule.targetModuleId);
    const tAsgn = toNullableString(rule.targetAssignmentId);

    if (rule.targetType === 'LESSON' && tLesson) {
      const found = allLessons.find((l) => l.id === tLesson);
      return found ? `Lesson: ${found.title}` : `Lesson (${tLesson.slice(0, 8)})`;
    }
    if (rule.targetType === 'MODULE' && tMod) {
      const found = tree.modules.find((m) => m.id === tMod);
      return found ? `Module: ${found.title}` : `Module (${tMod.slice(0, 8)})`;
    }
    if (rule.targetType === 'ASSIGNMENT' && tAsgn) {
      const found = assignments.find((a) => a.id === tAsgn);
      return found ? `Assignment: ${found.title}` : `Assignment (${tAsgn.slice(0, 8)})`;
    }
    return rule.targetType;
  };

  return (
    <div className="space-y-6" data-testid="teacher-section-workspace">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-5 shadow-sm">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold text-slate-900">
              {tree.sectionCode} — {tree.courseTitle}
            </h1>
            <Badge variant="success">{tree.sectionStatus}</Badge>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Instructor Authoring, Inline Rubric Grading, Peer Review, Academic Tickets, Forum &amp;
            Proctoring Forensics
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Badge variant="outline">{tree.modules.length} Modules</Badge>
          <Badge variant="outline">{allLessons.length} Lessons</Badge>
          <Badge variant="outline">{assignments.length} Assignments</Badge>
          <Badge variant="outline">{tickets.length} Tickets</Badge>
        </div>
      </div>

      <Tabs defaultValue="curriculum" className="w-full">
        <TabsList className="flex flex-wrap justify-start gap-1 h-auto p-1.5">
          <TabsTrigger value="curriculum" data-testid="teacher-tab-curriculum">
            <BookOpen className="mr-1.5 h-4 w-4" />
            Curriculum ({tree.modules.length})
          </TabsTrigger>
          <TabsTrigger value="unlock-rules" data-testid="teacher-tab-unlock-rules">
            <Lock className="mr-1.5 h-4 w-4" />
            DAG Rules ({tree.unlockRules.length})
          </TabsTrigger>
          <TabsTrigger value="assignments" data-testid="teacher-tab-assignments">
            <FileCheck2 className="mr-1.5 h-4 w-4" />
            Assignments ({assignments.length})
          </TabsTrigger>
          <TabsTrigger
            value="gradebook"
            data-testid="teacher-tab-gradebook"
            onClick={() => void refreshGradebook()}
          >
            <GraduationCap className="mr-1.5 h-4 w-4" />
            Gradebook
          </TabsTrigger>
          <TabsTrigger
            value="tickets"
            data-testid="teacher-tab-tickets"
            onClick={() => void refreshTickets()}
          >
            <TicketCheck className="mr-1.5 h-4 w-4" />
            Tickets ({tickets.length})
          </TabsTrigger>
          <TabsTrigger value="forum" data-testid="teacher-tab-forum">
            <MessageSquare className="mr-1.5 h-4 w-4" />
            Q&amp;A Forum
          </TabsTrigger>
          <TabsTrigger value="integrity" data-testid="teacher-tab-integrity">
            <ShieldAlert className="mr-1.5 h-4 w-4" />
            Proctoring
          </TabsTrigger>
          <TabsTrigger value="telemetry" data-testid="teacher-tab-telemetry">
            <Activity className="mr-1.5 h-4 w-4" />
            Telemetry
          </TabsTrigger>
        </TabsList>

        {/* TAB 1: CURRICULUM BUILDER */}
        <TabsContent value="curriculum" className="space-y-6">
          <div className="grid gap-6 lg:grid-cols-3">
            <Card className="lg:col-span-1">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Layers className="h-4 w-4 text-primary" />
                  New Curriculum Module
                </CardTitle>
                <CardDescription>
                  Organize section lessons into sequential mastery units.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleCreateModule} className="space-y-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="mod-title">Module Title</Label>
                    <Input
                      id="mod-title"
                      data-testid="create-module-title-input"
                      placeholder="e.g., Module 1: Raft Consensus"
                      {...moduleForm.register('title')}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="mod-desc">Description (Optional)</Label>
                    <Input
                      id="mod-desc"
                      data-testid="create-module-desc-input"
                      placeholder="Core safety & liveness properties"
                      {...moduleForm.register('description')}
                    />
                  </div>
                  <div className="flex items-center justify-between rounded-lg border p-3">
                    <div>
                      <p className="text-xs font-medium text-slate-900">Publish Immediately</p>
                      <p className="text-[11px] text-muted-foreground">Visible to students</p>
                    </div>
                    <Switch
                      checked={moduleForm.watch('isPublished')}
                      onCheckedChange={(checked) => moduleForm.setValue('isPublished', checked)}
                      data-testid="create-module-publish-switch"
                    />
                  </div>
                  <Button
                    type="submit"
                    className="w-full"
                    disabled={moduleForm.formState.isSubmitting}
                    data-testid="create-module-submit-btn"
                  >
                    <Plus className="mr-1.5 h-4 w-4" />
                    Add Module
                  </Button>
                </form>
              </CardContent>
            </Card>

            <div className="space-y-4 lg:col-span-2">
              {tree.modules.length === 0 ? (
                <Card>
                  <CardContent className="py-10 text-center text-sm text-muted-foreground">
                    No curriculum modules created yet.
                  </CardContent>
                </Card>
              ) : (
                tree.modules.map((mod, idx) => (
                  <Card key={mod.id} data-testid={`curriculum-module-card-${idx}`}>
                    <CardHeader className="pb-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <CardTitle className="text-base">{mod.title}</CardTitle>
                          {toNullableString(mod.description) && (
                            <CardDescription className="mt-0.5">
                              {toNullableString(mod.description)}
                            </CardDescription>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <Badge variant={mod.isPublished ? 'success' : 'secondary'}>
                            {mod.isPublished ? 'Published' : 'Draft'}
                          </Badge>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => handleToggleModulePublish(mod.id, mod.isPublished)}
                          >
                            {mod.isPublished ? 'Unpublish' : 'Publish'}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            data-testid={`open-add-lesson-btn-${idx}`}
                            onClick={() => {
                              setLessonTargetModuleId(mod.id);
                              setLessonTitle('');
                              setLessonMinioKey('');
                              setLessonUploadProgress(null);
                            }}
                          >
                            <Plus className="mr-1 h-3.5 w-3.5" />
                            Add Lesson
                          </Button>
                        </div>
                      </div>
                    </CardHeader>
                    <CardContent>
                      {mod.lessons.length === 0 ? (
                        <p className="text-xs text-muted-foreground">
                          No lessons in this module yet.
                        </p>
                      ) : (
                        <div className="space-y-2">
                          {mod.lessons.map((lesson) => {
                            const passScore = toNullableNumber(lesson.minPassScore);
                            const durationSec = toNullableNumber(lesson.mediaDurationSec);
                            return (
                              <div
                                key={lesson.id}
                                data-testid={`teacher-lesson-row-${lesson.title}`}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-slate-50/70 px-3.5 py-2.5 text-xs"
                              >
                                <div className="space-y-0.5">
                                  <div className="flex items-center gap-2">
                                    <span className="font-semibold text-slate-900">
                                      {lesson.title}
                                    </span>
                                    <Badge variant="outline">{lesson.type}</Badge>
                                    <Badge
                                      variant={lesson.isPublished ? 'success' : 'secondary'}
                                    >
                                      {lesson.isPublished ? 'Published' : 'Draft'}
                                    </Badge>
                                  </div>
                                  <p className="text-[11px] text-muted-foreground">
                                    {lesson.type === 'VIDEO' &&
                                      `Watch threshold: ${lesson.requiredWatchPercent}%${durationSec ? ` • Duration: ${durationSec}s` : ''}`}
                                    {lesson.type === 'QUIZ' &&
                                      `Pass threshold: ${passScore ?? 70}%`}
                                    {lesson.type === 'MARKDOWN' && 'Rich Markdown reading'}
                                    {lesson.type === 'DOCUMENT_PDF' && 'S3 Streamed PDF Document'}
                                  </p>
                                </div>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  onClick={() =>
                                    handleToggleLessonPublish(lesson.id, lesson.isPublished)
                                  }
                                >
                                  {lesson.isPublished ? 'Set Draft' : 'Publish'}
                                </Button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </CardContent>
                  </Card>
                ))
              )}
            </div>
          </div>
        </TabsContent>

        {/* TAB 2: PREREQUISITE UNLOCK RULES DAG */}
        <TabsContent value="unlock-rules" className="space-y-4">
          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
              <div>
                <CardTitle className="text-base">
                  Conditional Mastery Prerequisite Rules (Acyclic DAG)
                </CardTitle>
                <CardDescription>
                  Gate modules, lessons, or assignments behind video watch thresholds and quiz
                  scores with cycle detection.
                </CardDescription>
              </div>
              <Button
                type="button"
                data-testid="open-unlock-rule-drawer-btn"
                onClick={() => {
                  setDagCycleError(null);
                  if (!cond1LessonId && allLessons[0]) {
                    setCond1LessonId(allLessons[0].id);
                  }
                  if (!ruleTargetId && allLessons[1]) {
                    setRuleTargetType('LESSON');
                    setRuleTargetId(allLessons[1].id);
                  }
                  setUnlockDrawerOpen(true);
                }}
              >
                <Plus className="mr-1.5 h-4 w-4" />
                Add Prerequisite Rule
              </Button>
            </CardHeader>
            <CardContent>
              {tree.unlockRules.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  No conditional unlock rules configured yet.
                </p>
              ) : (
                <Table data-testid="unlock-rules-table">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Gated Target</TableHead>
                      <TableHead>Operator</TableHead>
                      <TableHead>Prerequisite Conditions</TableHead>
                      <TableHead className="text-right">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {tree.unlockRules.map((rule) => {
                      const condList =
                        rule.conditionsJson && rule.conditionsJson.length > 0
                          ? rule.conditionsJson
                          : toNullableString(rule.sourceLessonId)
                            ? [
                                {
                                  sourceLessonId: toNullableString(rule.sourceLessonId) ?? '',
                                  minWatchPercent:
                                    toNullableNumber(rule.minWatchPercent) ?? undefined,
                                  minQuizScore:
                                    toNullableNumber(rule.minQuizScore) ?? undefined,
                                },
                              ]
                            : [];
                      return (
                        <TableRow key={rule.id} data-testid={`unlock-rule-row-${rule.id}`}>
                          <TableCell className="font-medium">
                            {resolveRuleTargetLabel(rule)}
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline">{rule.ruleOperator}</Badge>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {condList.map((c, idx) => {
                              const srcTitle =
                                allLessons.find((l) => l.id === c.sourceLessonId)?.title ??
                                c.sourceLessonId.slice(0, 8);
                              return (
                                <span key={`${rule.id}-${idx}`} className="mr-2 inline-block">
                                  {idx > 0 ? ` ${rule.ruleOperator} ` : ''}
                                  <strong>{srcTitle}</strong>
                                  {c.minWatchPercent !== undefined
                                    ? ` (Watch ≥ ${c.minWatchPercent}%)`
                                    : ''}
                                  {c.minQuizScore !== undefined
                                    ? ` (Quiz ≥ ${c.minQuizScore}%)`
                                    : ''}
                                </span>
                              );
                            })}
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              data-testid={`delete-unlock-rule-btn-${rule.id}`}
                              onClick={() => handleDeleteUnlockRule(rule.id)}
                            >
                              <Trash2 className="h-4 w-4 text-red-600" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* TAB 3: MULTI-MODAL ASSIGNMENTS, RUBRICS & PEER REVIEW DISPATCH */}
        <TabsContent value="assignments" className="space-y-6">
          <div className="grid gap-6 lg:grid-cols-12">
            <Card className="lg:col-span-5">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <FileCheck2 className="h-4 w-4 text-primary" />
                  Create Multi-Modal Assignment
                </CardTitle>
                <CardDescription>
                  Rich-Text, Direct S3 File/Media, Gitea Auto-Grader, and Double-Blind Peer Review.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleCreateAssignment} className="space-y-3">
                  <div className="space-y-1">
                    <Label htmlFor="asgn-title">Assignment Title</Label>
                    <Input
                      id="asgn-title"
                      data-testid="create-assignment-title-input"
                      placeholder="e.g., Lab 1: Distributed KV Store"
                      {...assignmentForm.register('title')}
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label htmlFor="asgn-mode">Submission Mode</Label>
                      <select
                        id="asgn-mode"
                        data-testid="create-assignment-mode-select"
                        className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                        {...assignmentForm.register('submissionMode')}
                      >
                        <option value="RICH_TEXT">RICH_TEXT (Essay / Markdown)</option>
                        <option value="FILE_UPLOAD">FILE_UPLOAD (Direct S3 PUT)</option>
                        <option value="MEDIA_RECORD">MEDIA_RECORD (Audio / Video)</option>
                        <option value="GITEA_REPO">GITEA_REPO (Git Auto-Grader)</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="asgn-module">Link to Module</Label>
                      <select
                        id="asgn-module"
                        className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                        {...assignmentForm.register('moduleId')}
                      >
                        <option value="">Section-wide</option>
                        {tree.modules.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.title}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <Label htmlFor="asgn-instructions">Instructions (Markdown)</Label>
                    <textarea
                      id="asgn-instructions"
                      rows={3}
                      data-testid="create-assignment-instructions-input"
                      className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs font-mono"
                      {...assignmentForm.register('instructionsMarkdown')}
                    />
                  </div>

                  <div className="grid grid-cols-3 gap-2.5">
                    <div className="space-y-1">
                      <Label className="text-xs">Max Score</Label>
                      <Input
                        type="number"
                        data-testid="create-assignment-maxscore-input"
                        {...assignmentForm.register('maxScore')}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Max Attempts</Label>
                      <Input type="number" {...assignmentForm.register('maxAttempts')} />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Late % / Day</Label>
                      <Input
                        type="number"
                        {...assignmentForm.register('latePenaltyPerDayPercent')}
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between rounded-lg border p-2.5 text-xs">
                    <span>Enable Double-Blind Peer Review</span>
                    <Switch
                      checked={assignmentForm.watch('peerReviewEnabled')}
                      onCheckedChange={(val) =>
                        assignmentForm.setValue('peerReviewEnabled', val)
                      }
                      data-testid="create-assignment-peer-switch"
                    />
                  </div>

                  {(selectedMode === 'FILE_UPLOAD' || selectedMode === 'MEDIA_RECORD') && (
                    <div className="rounded-lg border bg-slate-50 p-3 space-y-2">
                      <Label className="text-xs">Allowed MIME Types</Label>
                      <Input
                        data-testid="create-assignment-mimes-input"
                        {...assignmentForm.register('allowedMimeTypesCsv')}
                      />
                    </div>
                  )}

                  {selectedMode === 'GITEA_REPO' && (
                    <div className="rounded-lg border bg-slate-50 p-3 space-y-2">
                      <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                        <GitBranch className="h-3.5 w-3.5 text-primary" />
                        Gitea Template &amp; Sandboxed Auto-Grader
                      </p>
                      <div className="grid grid-cols-2 gap-2">
                        <Input
                          data-testid="create-assignment-gitea-owner"
                          {...assignmentForm.register('giteaTemplateOwner')}
                        />
                        <Input
                          data-testid="create-assignment-gitea-repo"
                          {...assignmentForm.register('giteaTemplateRepo')}
                        />
                      </div>
                      <Input
                        data-testid="create-assignment-gitea-cmd"
                        {...assignmentForm.register('autogradeCommand')}
                      />
                    </div>
                  )}

                  <Button
                    type="submit"
                    className="w-full"
                    disabled={assignmentForm.formState.isSubmitting}
                    data-testid="create-assignment-submit-btn"
                  >
                    <Plus className="mr-1.5 h-4 w-4" />
                    Publish Assignment
                  </Button>
                </form>
              </CardContent>
            </Card>

            <div className="space-y-4 lg:col-span-7">
              {assignments.map((asgn) => (
                <Card key={asgn.id} data-testid={`teacher-assignment-card-${asgn.title}`}>
                  <CardHeader className="pb-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <CardTitle className="text-base">{asgn.title}</CardTitle>
                          <Badge variant="outline">{asgn.submissionMode}</Badge>
                          {asgn.peerReviewEnabled && (
                            <Badge variant="secondary">Peer Review</Badge>
                          )}
                          {asgn.rubric ? (
                            <Badge variant={asgn.rubric.isLocked ? 'warning' : 'success'}>
                              {asgn.rubric.isLocked
                                ? `Rubric Locked (${asgn.rubric.totalPoints} pts)`
                                : `Rubric Ready (${asgn.rubric.totalPoints} pts)`}
                            </Badge>
                          ) : (
                            <Badge variant="secondary">No Rubric</Badge>
                          )}
                        </div>
                        <CardDescription className="mt-1 text-xs">
                          Max Score: <strong>{asgn.maxScore}</strong> • Due:{' '}
                          {formatDateTime(asgn.dueDate)} • Late:{' '}
                          {asgn.latePenaltyPerDayPercent}%/day
                        </CardDescription>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          data-testid={`open-rubric-btn-${asgn.title}`}
                          onClick={() => openRubricBuilder(asgn)}
                        >
                          <Scale className="mr-1 h-3.5 w-3.5" />
                          Rubric
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          data-testid={`dispatch-peer-reviews-btn-${asgn.title}`}
                          onClick={() => void handleDispatchPeerReviews(asgn)}
                        >
                          <Shuffle className="mr-1 h-3.5 w-3.5" />
                          Dispatch Peer Review
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          data-testid={`inspect-submissions-btn-${asgn.title}`}
                          onClick={() => void handleInspectSubmissions(asgn)}
                        >
                          <Users className="mr-1 h-3.5 w-3.5" />
                          Submissions &amp; Grade
                        </Button>
                      </div>
                    </div>
                  </CardHeader>
                </Card>
              ))}
            </div>
          </div>
        </TabsContent>

        {/* TAB 4: SECTION GRADEBOOK & CSV EXPORT (US-026) */}
        <TabsContent value="gradebook" className="space-y-4">
          <Card data-testid="teacher-gradebook-card">
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
              <div>
                <CardTitle className="text-base">
                  Section Gradebook Matrix &amp; Course Final Scores
                </CardTitle>
                <CardDescription>
                  Weighted rollup across graded assignments with automatic late-penalty deductions
                  and letter grades.
                </CardDescription>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="export-gradebook-csv-btn"
                onClick={() => void handleExportGradebookCsv()}
              >
                <Download className="mr-1.5 h-3.5 w-3.5" />
                Export CSV
              </Button>
            </CardHeader>
            <CardContent>
              {!gradebook || gradebook.rows.length === 0 ? (
                <p className="py-6 text-center text-xs text-muted-foreground">
                  No enrolled student gradebook rows available yet.
                </p>
              ) : (
                <Table data-testid="teacher-gradebook-table">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Student</TableHead>
                      <TableHead>Attendance</TableHead>
                      <TableHead>Course Final Score</TableHead>
                      <TableHead>Letter Grade</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {gradebook.rows.map((row) => (
                      <TableRow key={row.studentId} data-testid={`gradebook-row-${row.email}`}>
                        <TableCell>
                          <div className="font-medium text-xs">{row.fullName}</div>
                          <div className="text-[11px] text-muted-foreground">{row.email}</div>
                        </TableCell>
                        <TableCell className="text-xs">{row.attendanceRate}%</TableCell>
                        <TableCell className="text-xs font-bold">
                          {toNullableNumber(row.courseFinalScore) !== null
                            ? `${toNullableNumber(row.courseFinalScore)}%`
                            : '—'}
                        </TableCell>
                        <TableCell>
                          <Badge variant="success">
                            {toNullableString(row.letterGrade) ?? 'IP'}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* TAB 5: ZERO-CONTACT ACADEMIC TICKETS REVIEW (US-028, US-029) */}
        <TabsContent value="tickets" className="space-y-4">
          <Card data-testid="teacher-tickets-review-card">
            <CardHeader>
              <CardTitle className="text-base">
                Zero-Contact Academic Tickets (Extensions &amp; Grade Appeals)
              </CardTitle>
              <CardDescription>
                Approve within policy to auto-extend effectiveDueDate or adjust GradeRecord, or
                escalate to Admin.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {tickets.length === 0 ? (
                <p className="py-6 text-center text-xs text-muted-foreground">
                  No academic tickets submitted in this section.
                </p>
              ) : (
                tickets.map((t) => {
                  const evUrl = toNullableString(t.evidenceDownloadUrl);
                  const prevScore = toNullableNumber(t.previousScore);
                  const adjScore = toNullableNumber(t.adjustedScore);
                  const reqDue = toNullableString(t.requestedDueDate);
                  return (
                    <div
                      key={t.id}
                      data-testid={`teacher-ticket-row-${t.ticketCode}`}
                      className="rounded-xl border p-4 space-y-2.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-bold text-slate-900">
                            {t.ticketCode}
                          </span>
                          <Badge variant="outline">{t.type}</Badge>
                          <Badge
                            variant={
                              t.status === 'APPROVED'
                                ? 'success'
                                : t.status === 'REJECTED'
                                  ? 'destructive'
                                  : 'warning'
                            }
                          >
                            {t.status}
                          </Badge>
                          <span className="text-muted-foreground">
                            {toNullableString(t.studentEmail) ?? ''}
                          </span>
                        </div>
                        {evUrl && (
                          <a
                            href={evUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center font-semibold text-primary hover:underline"
                          >
                            <ExternalLink className="mr-1 h-3.5 w-3.5" />
                            Preview S3 Evidence
                          </a>
                        )}
                      </div>

                      <p className="text-slate-800">{t.reasonMarkdown}</p>
                      {reqDue && (
                        <p className="text-[11px] text-muted-foreground">
                          Requested Extension Until: <strong>{formatDateTime(reqDue)}</strong>
                        </p>
                      )}
                      {prevScore !== null && (
                        <p className="text-[11px] text-muted-foreground">
                          Previous Score: <strong>{prevScore}</strong>
                          {adjScore !== null ? ` → Adjusted Score: ${adjScore}` : ''}
                        </p>
                      )}

                      {t.status === 'PENDING_TEACHER' && (
                        <div className="flex flex-wrap items-center gap-2 border-t pt-2.5">
                          <Input
                            value={ticketNotes[t.id] ?? ''}
                            onChange={(e) =>
                              setTicketNotes((prev) => ({ ...prev, [t.id]: e.target.value }))
                            }
                            placeholder="Resolution note…"
                            data-testid={`ticket-resolution-note-${t.ticketCode}`}
                            className="h-8 flex-1 text-xs"
                          />
                          {t.type === 'GRADE_APPEAL' && (
                            <Input
                              type="number"
                              value={ticketAdjustedScores[t.id] ?? ''}
                              onChange={(e) =>
                                setTicketAdjustedScores((prev) => ({
                                  ...prev,
                                  [t.id]: e.target.value,
                                }))
                              }
                              placeholder="Adjusted score"
                              data-testid={`ticket-adjusted-score-${t.ticketCode}`}
                              className="h-8 w-32 text-xs"
                            />
                          )}
                          <Button
                            type="button"
                            size="sm"
                            className="h-8"
                            data-testid={`ticket-approve-btn-${t.ticketCode}`}
                            onClick={() => void handleReviewTicket(t.id, 'APPROVED')}
                          >
                            Approve
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-8"
                            data-testid={`ticket-escalate-btn-${t.ticketCode}`}
                            onClick={() => void handleReviewTicket(t.id, 'ESCALATED_ADMIN')}
                          >
                            Escalate Admin
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            className="h-8"
                            onClick={() => void handleReviewTicket(t.id, 'REJECTED')}
                          >
                            Reject
                          </Button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* TAB 6: CONTEXTUAL Q&A MODERATION (US-030) */}
        <TabsContent value="forum">
          <ContextualForumPanel
            sectionId={sectionId}
            canModerate={true}
            contextLabel={`${tree.sectionCode} Course-Wide Q&A`}
          />
        </TabsContent>

        {/* TAB 7: PROCTORING INTEGRITY DASHBOARD (US-032) */}
        <TabsContent value="integrity">
          <IntegrityReportPanel sectionId={sectionId} />
        </TabsContent>

        {/* TAB 8: TELEMETRY ATTENDANCE */}
        <TabsContent value="telemetry" className="space-y-4">
          <div className="flex justify-end">
            <Button
              type="button"
              variant="outline"
              onClick={refreshAttendanceMatrix}
              data-testid="refresh-attendance-matrix-btn"
            >
              <RefreshCw className="mr-1.5 h-4 w-4" />
              Refresh Telemetry
            </Button>
          </div>
          <Card>
            <CardContent className="pt-6">
              {attendance && attendance.students.length > 0 ? (
                <Table data-testid="teacher-attendance-table">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Student</TableHead>
                      <TableHead>Attendance</TableHead>
                      <TableHead>Credited Lessons</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {attendance.students.map((stu) => (
                      <TableRow key={stu.studentId}>
                        <TableCell className="text-xs font-medium">{stu.fullName}</TableCell>
                        <TableCell className="text-xs">{stu.attendanceRate}%</TableCell>
                        <TableCell className="text-xs">
                          {stu.creditedLessonsCount}/{stu.totalPublishedLessons}
                        </TableCell>
                        <TableCell>
                          <Badge variant={stu.atRisk ? 'destructive' : 'success'}>
                            {stu.atRisk ? 'AT RISK' : 'On Track'}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : (
                <p className="text-xs text-muted-foreground text-center py-4">
                  No student telemetry rows yet.
                </p>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* LESSON BUILDER MODAL */}
      <Dialog
        open={lessonTargetModuleId !== null}
        onOpenChange={(open) => {
          if (!open) setLessonTargetModuleId(null);
        }}
      >
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto" data-testid="create-lesson-dialog">
          <DialogHeader>
            <DialogTitle>Author New Lesson</DialogTitle>
            <DialogDescription>
              Configure Video S3 stream, PDF handout, Markdown reading, or Proctored Quiz.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateLesson} className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="lesson-title">Lesson Title</Label>
                <Input
                  id="lesson-title"
                  required
                  data-testid="create-lesson-title-input"
                  value={lessonTitle}
                  onChange={(e) => setLessonTitle(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="lesson-type">Lesson Modality</Label>
                <select
                  id="lesson-type"
                  data-testid="create-lesson-type-select"
                  value={lessonType}
                  onChange={(e) =>
                    setLessonType(
                      e.target.value as 'VIDEO' | 'DOCUMENT_PDF' | 'MARKDOWN' | 'QUIZ',
                    )
                  }
                  className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                >
                  <option value="VIDEO">VIDEO</option>
                  <option value="DOCUMENT_PDF">DOCUMENT_PDF</option>
                  <option value="MARKDOWN">MARKDOWN</option>
                  <option value="QUIZ">QUIZ</option>
                </select>
              </div>
            </div>

            {(lessonType === 'VIDEO' || lessonType === 'DOCUMENT_PDF') && (
              <div className="rounded-lg border bg-slate-50 p-3.5 space-y-3">
                <Label className="flex items-center gap-1.5 text-xs font-semibold">
                  <UploadCloud className="h-4 w-4 text-primary" />
                  Direct-to-MinIO Curriculum Upload {lessonUploadProgress !== null ? `(${lessonUploadProgress}%)` : ''}
                </Label>
                <Input
                  type="file"
                  data-testid="create-lesson-file-input"
                  onChange={handleCurriculumMediaSelect}
                />
                <div className="grid grid-cols-2 gap-3">
                  <Input
                    value={lessonMinioKey}
                    onChange={(e) => setLessonMinioKey(e.target.value)}
                    placeholder="MinIO Object Key"
                    data-testid="create-lesson-minio-key-input"
                  />
                  {lessonType === 'VIDEO' && (
                    <Input
                      type="number"
                      min={5}
                      value={lessonDurationSec}
                      onChange={(e) => setLessonDurationSec(Number(e.target.value) || 60)}
                      data-testid="create-lesson-duration-input"
                    />
                  )}
                </div>
                {lessonType === 'VIDEO' && (
                  <Input
                    type="number"
                    min={10}
                    max={100}
                    value={lessonRequiredWatchPct}
                    onChange={(e) => setLessonRequiredWatchPct(Number(e.target.value) || 85)}
                    data-testid="create-lesson-watchpct-input"
                  />
                )}
              </div>
            )}

            {lessonType === 'MARKDOWN' && (
              <textarea
                rows={5}
                value={lessonMarkdown}
                onChange={(e) => setLessonMarkdown(e.target.value)}
                data-testid="create-lesson-markdown-input"
                className="w-full rounded-md border p-3 text-xs font-mono"
              />
            )}

            {lessonType === 'QUIZ' && (
              <div className="rounded-lg border bg-slate-50 p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <Label className="flex items-center gap-1.5 text-xs font-semibold">
                    <ListChecks className="h-4 w-4 text-primary" />
                    Quiz Schema Builder
                  </Label>
                  <div className="flex items-center gap-2">
                    <Label className="text-xs">Pass %:</Label>
                    <Input
                      type="number"
                      className="h-8 w-20 text-xs"
                      value={lessonMinPassScore}
                      onChange={(e) => setLessonMinPassScore(Number(e.target.value) || 80)}
                      data-testid="create-lesson-passscore-input"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between rounded border bg-white p-2.5 text-xs">
                  <span>Enable Remote Exam Integrity Proctoring (Tab &amp; Webcam S3)</span>
                  <Switch
                    checked={lessonProctoringEnabled}
                    onCheckedChange={setLessonProctoringEnabled}
                    data-testid="create-lesson-proctoring-switch"
                  />
                </div>
                {quizQuestions.map((q, qIdx) => (
                  <div key={q.id} className="rounded border bg-white p-3 space-y-2 text-xs">
                    <Input
                      value={q.prompt}
                      onChange={(e) =>
                        setQuizQuestions((prev) =>
                          prev.map((item, i) =>
                            i === qIdx ? { ...item, prompt: e.target.value } : item,
                          ),
                        )
                      }
                      data-testid={`quiz-builder-prompt-${qIdx}`}
                    />
                    <div className="grid grid-cols-3 gap-2">
                      <Input
                        value={q.optionA}
                        onChange={(e) =>
                          setQuizQuestions((prev) =>
                            prev.map((item, i) =>
                              i === qIdx ? { ...item, optionA: e.target.value } : item,
                            ),
                          )
                        }
                      />
                      <Input
                        value={q.optionB}
                        onChange={(e) =>
                          setQuizQuestions((prev) =>
                            prev.map((item, i) =>
                              i === qIdx ? { ...item, optionB: e.target.value } : item,
                            ),
                          )
                        }
                      />
                      <Input
                        value={q.optionC}
                        onChange={(e) =>
                          setQuizQuestions((prev) =>
                            prev.map((item, i) =>
                              i === qIdx ? { ...item, optionC: e.target.value } : item,
                            ),
                          )
                        }
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="flex items-center justify-between rounded-lg border p-3">
              <span className="text-xs font-medium">Publish Lesson Immediately</span>
              <Switch
                checked={lessonPublished}
                onCheckedChange={setLessonPublished}
                data-testid="create-lesson-publish-switch"
              />
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setLessonTargetModuleId(null)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isSavingLesson}
                data-testid="create-lesson-submit-btn"
              >
                Save Lesson
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* UNLOCK RULE DRAWER */}
      <Dialog open={unlockDrawerOpen} onOpenChange={setUnlockDrawerOpen}>
        <SheetContent data-testid="unlock-rule-drawer">
          <DialogHeader>
            <DialogTitle>Configure Prerequisite Unlock Rule (DAG)</DialogTitle>
            <DialogDescription>
              Enforce sequential mastery with automatic cycle detection.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateUnlockRule} className="mt-4 space-y-4">
            {dagCycleError && (
              <div
                data-testid="dag-cycle-error-alert"
                className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-900"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                <span>{dagCycleError}</span>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <select
                data-testid="unlock-target-type-select"
                value={ruleTargetType}
                onChange={(e) => {
                  setRuleTargetType(e.target.value as 'LESSON' | 'MODULE' | 'ASSIGNMENT');
                  setRuleTargetId('');
                }}
                className="flex h-10 w-full rounded-md border px-3 text-sm"
              >
                <option value="LESSON">Lesson</option>
                <option value="ASSIGNMENT">Assignment</option>
                <option value="MODULE">Module</option>
              </select>
              <select
                data-testid="unlock-operator-select"
                value={ruleOperator}
                onChange={(e) => setRuleOperator(e.target.value as 'AND' | 'OR')}
                className="flex h-10 w-full rounded-md border px-3 text-sm"
              >
                <option value="AND">AND (All conditions required)</option>
                <option value="OR">OR (Any condition unlocks)</option>
              </select>
            </div>

            <select
              data-testid="unlock-target-id-select"
              value={ruleTargetId}
              onChange={(e) => setRuleTargetId(e.target.value)}
              className="flex h-10 w-full rounded-md border px-3 text-sm"
            >
              <option value="">-- Choose target to lock --</option>
              {ruleTargetType === 'LESSON' &&
                allLessons.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.moduleTitle} → {l.title} ({l.type})
                  </option>
                ))}
              {ruleTargetType === 'ASSIGNMENT' &&
                assignments.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.title} ({a.submissionMode})
                  </option>
                ))}
              {ruleTargetType === 'MODULE' &&
                tree.modules.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.title}
                  </option>
                ))}
            </select>

            <div className="rounded-lg border bg-slate-50 p-3 space-y-2">
              <select
                data-testid="unlock-cond1-lesson-select"
                value={cond1LessonId}
                onChange={(e) => setCond1LessonId(e.target.value)}
                className="flex h-9 w-full rounded-md border bg-white px-2.5 text-xs"
              >
                <option value="">-- Select prerequisite lesson --</option>
                {allLessons.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.title} ({l.type})
                  </option>
                ))}
              </select>
              <div className="grid grid-cols-2 gap-2">
                <Input
                  type="number"
                  placeholder="Min Watch %"
                  data-testid="unlock-cond1-watch-input"
                  value={cond1WatchPct}
                  onChange={(e) => setCond1WatchPct(e.target.value)}
                />
                <Input
                  type="number"
                  placeholder="Min Quiz %"
                  data-testid="unlock-cond1-quiz-input"
                  value={cond1QuizScore}
                  onChange={(e) => setCond1QuizScore(e.target.value)}
                />
              </div>
            </div>

            <div className="flex items-center justify-between rounded-lg border p-3">
              <span className="text-xs font-medium">Add Compound Condition #2</span>
              <Switch
                checked={enableSecondCondition}
                onCheckedChange={setEnableSecondCondition}
                data-testid="unlock-enable-cond2-switch"
              />
            </div>

            {enableSecondCondition && (
              <div className="rounded-lg border bg-slate-50 p-3 space-y-2">
                <select
                  data-testid="unlock-cond2-lesson-select"
                  value={cond2LessonId}
                  onChange={(e) => setCond2LessonId(e.target.value)}
                  className="flex h-9 w-full rounded-md border bg-white px-2.5 text-xs"
                >
                  <option value="">-- Select 2nd prerequisite lesson --</option>
                  {allLessons.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.title} ({l.type})
                    </option>
                  ))}
                </select>
                <div className="grid grid-cols-2 gap-2">
                  <Input
                    type="number"
                    placeholder="Min Watch %"
                    value={cond2WatchPct}
                    onChange={(e) => setCond2WatchPct(e.target.value)}
                  />
                  <Input
                    type="number"
                    placeholder="Min Quiz %"
                    data-testid="unlock-cond2-quiz-input"
                    value={cond2QuizScore}
                    onChange={(e) => setCond2QuizScore(e.target.value)}
                  />
                </div>
              </div>
            )}

            <DialogFooter>
              <Button type="submit" disabled={isSavingRule} data-testid="save-unlock-rule-btn">
                Save Unlock Rule
              </Button>
            </DialogFooter>
          </form>
        </SheetContent>
      </Dialog>

      {/* RUBRIC MATRIX MODAL */}
      <Dialog
        open={rubricAssignment !== null}
        onOpenChange={(open) => {
          if (!open) setRubricAssignment(null);
        }}
      >
        <DialogContent className="max-w-2xl" data-testid="rubric-matrix-dialog">
          <DialogHeader>
            <DialogTitle>Weighted Rubric Matrix Builder</DialogTitle>
            <DialogDescription>
              Criteria maxPoints must sum to {rubricAssignment?.maxScore ?? 100} points.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveRubric} className="space-y-4">
            {rubricError && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-900">
                {rubricError}
              </div>
            )}
            <div className="flex items-center justify-between rounded-lg border bg-slate-50 px-3.5 py-2 text-xs">
              <span>Criteria Point Sum:</span>
              <span data-testid="rubric-points-sum-badge" className="font-bold text-emerald-700">
                {rubricPointsSum} / {rubricAssignment?.maxScore ?? 100} pts
                {rubricPointsSum === (rubricAssignment?.maxScore ?? 100) && (
                  <CheckCircle2 className="ml-1 inline h-4 w-4 text-emerald-600" />
                )}
              </span>
            </div>
            <Input
              value={rubricTitle}
              onChange={(e) => setRubricTitle(e.target.value)}
              data-testid="rubric-title-input"
            />
            <div className="space-y-2 max-h-60 overflow-y-auto">
              {rubricCriteria.map((criterion, idx) => (
                <div key={idx} className="grid grid-cols-4 gap-2 rounded border p-2.5">
                  <Input
                    className="col-span-3"
                    value={criterion.title}
                    onChange={(e) =>
                      setRubricCriteria((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, title: e.target.value } : item,
                        ),
                      )
                    }
                  />
                  <Input
                    type="number"
                    value={criterion.maxPoints}
                    onChange={(e) =>
                      setRubricCriteria((prev) =>
                        prev.map((item, i) =>
                          i === idx
                            ? { ...item, maxPoints: Number(e.target.value) || 0 }
                            : item,
                        ),
                      )
                    }
                  />
                </div>
              ))}
            </div>
            <DialogFooter>
              <Button
                type="submit"
                disabled={isSavingRubric}
                data-testid="save-rubric-submit-btn"
              >
                Save Weighted Rubric
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* SUBMISSIONS ROSTER + SPLIT-SCREEN INLINE GRADER DIALOG (US-026) */}
      <Dialog
        open={inspectedAssignment !== null}
        onOpenChange={(open) => {
          if (!open) {
            setInspectedAssignment(null);
            setGradingSubmissionId(null);
          }
        }}
      >
        <DialogContent className="max-w-5xl max-h-[90vh] overflow-y-auto" data-testid="teacher-submissions-dialog">
          <DialogHeader>
            <DialogTitle>
              {gradingSubmissionId
                ? `Split-Screen Inline Grader — ${inspectedAssignment?.title}`
                : `Submissions — ${inspectedAssignment?.title}`}
            </DialogTitle>
            <DialogDescription>
              Inspect attempts, pin inline annotations, and publish weighted Rubric grades.
            </DialogDescription>
          </DialogHeader>

          {gradingSubmissionId && inspectedAssignment ? (
            <div className="space-y-3">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setGradingSubmissionId(null)}
              >
                ← Back to Submissions Roster
              </Button>
              <InlineSubmissionGrader
                sectionId={sectionId}
                submissionId={gradingSubmissionId}
                maxScore={inspectedAssignment.maxScore}
                onGraded={async () => {
                  await handleInspectSubmissions(inspectedAssignment);
                  await refreshCurriculumAndAssignments();
                  await refreshGradebook();
                }}
              />
            </div>
          ) : isLoadingSubmissions ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              Loading student submissions…
            </p>
          ) : assignmentSubmissions.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              No student submissions recorded yet.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Student</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Attempts</TableHead>
                  <TableHead>Score</TableHead>
                  <TableHead className="text-right">Inline Grader</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {assignmentSubmissions.map((sub) => {
                  const score = toNullableNumber(sub.finalScore);
                  return (
                    <TableRow key={sub.id}>
                      <TableCell>
                        <div className="font-medium text-xs">{sub.studentName ?? 'Student'}</div>
                        <div className="text-[11px] text-muted-foreground">
                          {sub.studentEmail}
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline">{sub.status}</Badge>
                      </TableCell>
                      <TableCell className="text-xs">#{sub.latestAttemptNumber}</TableCell>
                      <TableCell className="text-xs font-semibold">
                        {score !== null ? `${score}` : 'Pending'}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          type="button"
                          size="sm"
                          data-testid={`open-inline-grader-btn-${sub.studentEmail ?? sub.id}`}
                          onClick={() => setGradingSubmissionId(sub.id)}
                        >
                          Grade &amp; Annotate
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
