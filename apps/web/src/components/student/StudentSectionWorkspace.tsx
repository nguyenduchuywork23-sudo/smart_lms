'use client';

import * as React from 'react';
import {
  BookOpen,
  CheckCircle2,
  ExternalLink,
  FileCheck2,
  FileText,
  GraduationCap,
  ListChecks,
  Lock,
  MessageSquare,
  PlayCircle,
  Scale,
  Shuffle,
  TicketCheck,
  Unlock,
} from 'lucide-react';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest, ClientApiError } from '@/lib/api-client';
import {
  parseQuizSchema,
  toNullableBoolean,
  toNullableNumber,
  toNullableString,
} from '@/lib/curriculum-helpers';
import { formatDateTime } from '@/lib/utils';
import { useToast } from '@/components/ui/toast-provider';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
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
import { VideoTelemetryPlayer } from './VideoTelemetryPlayer';
import { RichTextSubmissionEditor } from './RichTextSubmissionEditor';
import { DirectMinioUploader } from './DirectMinioUploader';
import { GiteaWorkspacePanel } from './GiteaWorkspacePanel';
import { ExamIntegrityMonitor } from './ExamIntegrityMonitor';
import { StudentPeerReviewPanel } from './StudentPeerReviewPanel';
import { StudentTicketsPanel } from './StudentTicketsPanel';

export interface StudentSectionWorkspaceProps {
  sectionId: string;
  initialTree: ApiSchemas['CurriculumTreeResponseDto'];
  initialAssignments: ApiSchemas['AssignmentResponseDto'][];
  initialGradebook?: ApiSchemas['SectionGradebookResponseDto'] | null;
}

function formatPrerequisiteHint(
  unmetList: ApiSchemas['UnmetPrerequisiteDto'][],
): string {
  if (unmetList.length === 0) return '';
  return unmetList
    .map((u) => {
      const title = toNullableString(u.sourceLessonTitle) ?? 'Prerequisite Lesson';
      const reqWatch = toNullableNumber(u.requiredWatchPercent);
      const reqQuiz = toNullableNumber(u.requiredQuizScore);
      const parts: string[] = [];
      if (reqWatch !== null) {
        parts.push(`Watch "${title}" ≥ ${reqWatch}% (now ${u.currentWatchPercent}%)`);
      }
      if (reqQuiz !== null) {
        const curQuiz = toNullableNumber(u.currentQuizScore) ?? 0;
        parts.push(`Quiz "${title}" ≥ ${reqQuiz}% (best ${curQuiz}%)`);
      }
      return parts.join(' & ') || `Complete "${title}"`;
    })
    .join(' • ');
}

export function StudentSectionWorkspace({
  sectionId,
  initialTree,
  initialAssignments,
  initialGradebook = null,
}: StudentSectionWorkspaceProps): React.ReactElement {
  const { pushToast } = useToast();

  const [isHydrated, setIsHydrated] = React.useState<boolean>(false);
  React.useEffect(() => {
    setIsHydrated(true);
  }, []);

  const [tree, setTree] = React.useState<ApiSchemas['CurriculumTreeResponseDto']>(initialTree);
  const [assignments, setAssignments] =
    React.useState<ApiSchemas['AssignmentResponseDto'][]>(initialAssignments);
  const [gradebook, setGradebook] =
    React.useState<ApiSchemas['SectionGradebookResponseDto'] | null>(initialGradebook);

  // Active Lesson Viewer state
  const [activeLessonContent, setActiveLessonContent] =
    React.useState<ApiSchemas['UnlockedLessonContentResponseDto'] | null>(null);
  const [isLoadingLesson, setIsLoadingLesson] = React.useState<boolean>(false);
  const [lockedLessonBanner, setLockedLessonBanner] = React.useState<string | null>(null);

  // Quiz Runner state
  const [quizSelections, setQuizSelections] = React.useState<Record<string, string>>({});
  const [quizResult, setQuizResult] =
    React.useState<ApiSchemas['QuizAttemptResponseDto'] | null>(null);
  const [isSubmittingQuiz, setIsSubmittingQuiz] = React.useState<boolean>(false);

  // Active Assignment Submission Workspace state
  const [selectedAssignmentId, setSelectedAssignmentId] = React.useState<string | null>(
    initialAssignments.find((a) => a.isUnlocked)?.id ?? initialAssignments[0]?.id ?? null,
  );
  const [submissionWorkspace, setSubmissionWorkspace] =
    React.useState<ApiSchemas['FullSubmissionWorkspaceDto'] | null>(null);
  const [isLoadingWorkspace, setIsLoadingWorkspace] = React.useState<boolean>(false);

  const selectedAssignment = React.useMemo(
    () => assignments.find((a) => a.id === selectedAssignmentId) ?? null,
    [assignments, selectedAssignmentId],
  );

  const refreshUnlockMap = React.useCallback(async (): Promise<void> => {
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

  const refreshTranscript = React.useCallback(async (): Promise<void> => {
    const gb = await apiClientRequest<ApiSchemas['SectionGradebookResponseDto']>(
      `/sections/${sectionId}/gradebook`,
    );
    setGradebook(gb);
  }, [sectionId]);

  const loadAssignmentWorkspace = React.useCallback(
    async (assignmentId: string, isUnlocked: boolean): Promise<void> => {
      if (!isUnlocked) {
        setSubmissionWorkspace(null);
        return;
      }
      setIsLoadingWorkspace(true);
      try {
        const ws = await apiClientRequest<ApiSchemas['FullSubmissionWorkspaceDto']>(
          `/sections/${sectionId}/assignments/${assignmentId}/my-submission`,
        );
        setSubmissionWorkspace(ws);
      } catch {
        setSubmissionWorkspace(null);
      } finally {
        setIsLoadingWorkspace(false);
      }
    },
    [sectionId],
  );

  React.useEffect(() => {
    if (selectedAssignment) {
      void loadAssignmentWorkspace(selectedAssignment.id, selectedAssignment.isUnlocked);
    }
  }, [loadAssignmentWorkspace, selectedAssignment]);

  const handleOpenLesson = async (
    lesson: ApiSchemas['CurriculumLessonNodeDto'],
  ): Promise<void> => {
    setLockedLessonBanner(null);
    setQuizResult(null);

    if (!lesson.isUnlocked) {
      const hint = formatPrerequisiteHint(lesson.unmetPrerequisites);
      setLockedLessonBanner(
        hint || 'This lesson is locked until prerequisite mastery conditions are met.',
      );
      return;
    }

    setIsLoadingLesson(true);
    try {
      const content = await apiClientRequest<ApiSchemas['UnlockedLessonContentResponseDto']>(
        `/sections/${sectionId}/lessons/${lesson.id}/content`,
      );
      setActiveLessonContent(content);

      const parsedQuiz = parseQuizSchema(content.quizSchemaJson);
      if (parsedQuiz) {
        const defaults: Record<string, string> = {};
        for (const q of parsedQuiz.questions) {
          if (q.options[0]) {
            defaults[q.id] = q.options[0].id;
          }
        }
        setQuizSelections(defaults);
      }
    } catch (err: unknown) {
      if (err instanceof ClientApiError && err.statusCode === 403) {
        setLockedLessonBanner(`${err.errorCode}: ${err.message}`);
      } else {
        const msg = err instanceof Error ? err.message : 'Could not load lesson content';
        pushToast({ title: 'Lesson Load Error', description: msg, variant: 'destructive' });
      }
    } finally {
      setIsLoadingLesson(false);
    }
  };

  const handleSubmitQuiz = async (): Promise<void> => {
    if (!activeLessonContent) return;
    const parsedQuiz = parseQuizSchema(activeLessonContent.quizSchemaJson);
    if (!parsedQuiz) return;

    setIsSubmittingQuiz(true);
    try {
      const answers = parsedQuiz.questions.map((q) => ({
        questionId: q.id,
        selectedOptionIds: quizSelections[q.id] ? [quizSelections[q.id]!] : [],
      }));

      const res = await apiClientRequest<ApiSchemas['QuizAttemptResponseDto']>(
        `/sections/${sectionId}/lessons/${activeLessonContent.id}/quiz-attempt`,
        {
          method: 'POST',
          body: { answers },
        },
      );
      setQuizResult(res);
      await refreshUnlockMap();
      pushToast({
        title: res.passed
          ? `Quiz Passed (${res.attemptScorePercent}%)`
          : `Quiz Attempt Scored (${res.attemptScorePercent}%)`,
        description: res.passed
          ? 'Downstream prerequisite gates have been re-evaluated!'
          : `Minimum passing score is ${toNullableNumber(res.minPassScore) ?? 70}%.`,
        variant: res.passed ? 'success' : 'default',
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Quiz submission failed';
      pushToast({ title: 'Quiz Error', description: msg, variant: 'destructive' });
    } finally {
      setIsSubmittingQuiz(false);
    }
  };

  const parsedActiveQuiz = activeLessonContent
    ? parseQuizSchema(activeLessonContent.quizSchemaJson)
    : null;

  const latestAttemptAnnotations = submissionWorkspace?.attempts[0]?.annotations ?? [];
  const receivedPeerReviews = submissionWorkspace?.receivedPeerReviews ?? [];

  return (
    <div
      className="space-y-6"
      data-testid="student-section-workspace"
      data-hydrated={isHydrated ? 'true' : 'false'}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-5 shadow-sm">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold text-slate-900">
              {tree.sectionCode} — {tree.courseTitle}
            </h1>
            <Badge variant="success">{tree.sectionStatus}</Badge>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Sequential Conditional Mastery Map, Multi-Modal Submissions, Double-Blind Peer Review
            &amp; Academic Transcript
          </p>
        </div>
      </div>

      <Tabs defaultValue="learning" className="w-full">
        <TabsList className="flex flex-wrap justify-start gap-1 h-auto p-1.5">
          <TabsTrigger value="learning" data-testid="student-tab-learning">
            <BookOpen className="mr-1.5 h-4 w-4" />
            Learning &amp; Assignments
          </TabsTrigger>
          <TabsTrigger value="peer-review" data-testid="student-tab-peer-review">
            <Shuffle className="mr-1.5 h-4 w-4" />
            Peer Review
          </TabsTrigger>
          <TabsTrigger value="tickets" data-testid="student-tab-tickets">
            <TicketCheck className="mr-1.5 h-4 w-4" />
            Extensions &amp; Appeals
          </TabsTrigger>
          <TabsTrigger
            value="transcript"
            data-testid="student-tab-transcript"
            onClick={() => void refreshTranscript()}
          >
            <GraduationCap className="mr-1.5 h-4 w-4" />
            My Transcript
          </TabsTrigger>
          <TabsTrigger value="forum" data-testid="student-tab-forum">
            <MessageSquare className="mr-1.5 h-4 w-4" />
            Course Q&amp;A
          </TabsTrigger>
        </TabsList>

        {/* TAB 1: LEARNING & MULTI-MODAL ASSIGNMENTS */}
        <TabsContent value="learning" className="space-y-6">
          {lockedLessonBanner && (
            <div
              data-testid="student-locked-lesson-banner"
              className="flex items-center gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950"
            >
              <Lock className="h-4 w-4 shrink-0 text-amber-700" />
              <span>
                <strong>Prerequisite Gate Active:</strong> {lockedLessonBanner}
              </span>
            </div>
          )}

          <div className="grid gap-6 lg:grid-cols-12">
            <Card className="lg:col-span-5">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <BookOpen className="h-5 w-5 text-primary" />
                  Sequential Module Map ({tree.modules.length})
                </CardTitle>
                <CardDescription>
                  Complete video watch thresholds and quizzes to unlock downstream content.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {tree.modules.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Your instructor has not published modules for this section yet.
                  </p>
                ) : (
                  tree.modules.map((mod) => (
                    <div
                      key={mod.id}
                      data-testid={`student-module-card-${mod.title}`}
                      className="rounded-xl border p-3.5 space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-semibold text-sm text-slate-900">{mod.title}</p>
                        <Badge variant={mod.isUnlocked ? 'success' : 'secondary'}>
                          {mod.isUnlocked ? 'Unlocked' : 'Locked'}
                        </Badge>
                      </div>

                      <ul className="space-y-1.5">
                        {mod.lessons.map((lesson) => {
                          const credited = toNullableBoolean(lesson.attendanceCredited) === true;
                          const watchPct = toNullableNumber(lesson.watchedPercent);
                          const bestQuiz = toNullableNumber(lesson.bestQuizScore);
                          const isActive = activeLessonContent?.id === lesson.id;

                          return (
                            <li key={lesson.id}>
                              <button
                                type="button"
                                data-testid={`student-lesson-btn-${lesson.title}`}
                                onClick={() => void handleOpenLesson(lesson)}
                                className={`w-full rounded-lg border px-3 py-2 text-left text-xs transition-all ${
                                  isActive
                                    ? 'border-primary bg-sky-50/70 ring-1 ring-primary'
                                    : lesson.isUnlocked
                                      ? 'border-slate-200 bg-white hover:bg-slate-50'
                                      : 'border-slate-200 bg-slate-100/70 text-slate-500'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="flex items-center gap-1.5 font-medium">
                                    {lesson.isUnlocked ? (
                                      credited ? (
                                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                                      ) : (
                                        <Unlock className="h-3.5 w-3.5 text-emerald-600" />
                                      )
                                    ) : (
                                      <Lock
                                        className="h-3.5 w-3.5 text-amber-600"
                                        data-testid={`lesson-locked-icon-${lesson.title}`}
                                      />
                                    )}
                                    {lesson.title}
                                  </span>
                                  <div className="flex items-center gap-1.5">
                                    {watchPct !== null && lesson.type === 'VIDEO' && (
                                      <span className="text-[10px] text-muted-foreground">
                                        {watchPct}%
                                      </span>
                                    )}
                                    {bestQuiz !== null && lesson.type === 'QUIZ' && (
                                      <span className="text-[10px] text-muted-foreground">
                                        {bestQuiz}%
                                      </span>
                                    )}
                                    <Badge variant="outline">{lesson.type}</Badge>
                                  </div>
                                </div>

                                {!lesson.isUnlocked && lesson.unmetPrerequisites.length > 0 && (
                                  <p
                                    className="mt-1 text-[11px] text-amber-800"
                                    data-testid={`lesson-unmet-hint-${lesson.title}`}
                                  >
                                    Requires: {formatPrerequisiteHint(lesson.unmetPrerequisites)}
                                  </p>
                                )}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>

            <div className="space-y-6 lg:col-span-7">
              {isLoadingLesson ? (
                <Card>
                  <CardContent className="py-8 text-center text-sm text-muted-foreground">
                    Loading unlocked lesson content…
                  </CardContent>
                </Card>
              ) : (
                activeLessonContent && (
                  <Card data-testid="student-active-lesson-viewer">
                    <CardHeader className="pb-3">
                      <div className="flex items-center justify-between">
                        <CardTitle className="flex items-center gap-2 text-base">
                          {activeLessonContent.type === 'VIDEO' && (
                            <PlayCircle className="h-5 w-5 text-primary" />
                          )}
                          {activeLessonContent.type === 'QUIZ' && (
                            <ListChecks className="h-5 w-5 text-primary" />
                          )}
                          {(activeLessonContent.type === 'MARKDOWN' ||
                            activeLessonContent.type === 'DOCUMENT_PDF') && (
                            <FileText className="h-5 w-5 text-primary" />
                          )}
                          {activeLessonContent.title}
                        </CardTitle>
                        <Badge variant="outline">{activeLessonContent.type}</Badge>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      {activeLessonContent.type === 'VIDEO' && (
                        <VideoTelemetryPlayer
                          sectionId={sectionId}
                          lessonId={activeLessonContent.id}
                          streamingUrl={toNullableString(activeLessonContent.streamingUrl)}
                          mediaDurationSec={
                            toNullableNumber(activeLessonContent.mediaDurationSec) ?? 60
                          }
                          requiredWatchPercent={activeLessonContent.requiredWatchPercent}
                          initialWatchedSeconds={
                            activeLessonContent.telemetry?.watchedSeconds ?? 0
                          }
                          initialMaxPositionSec={
                            activeLessonContent.telemetry?.maxPositionSec ?? 0
                          }
                          initialWatchPercent={
                            activeLessonContent.telemetry?.watchPercent ?? 0
                          }
                          initialAttendanceCredited={
                            activeLessonContent.telemetry?.attendanceCredited ?? false
                          }
                          onTelemetryUpdated={async () => {
                            await refreshUnlockMap();
                          }}
                        />
                      )}

                      {activeLessonContent.type === 'MARKDOWN' && (
                        <div
                          data-testid="markdown-lesson-body"
                          className="whitespace-pre-wrap rounded-xl border bg-slate-50 p-4 text-sm text-slate-800"
                        >
                          {toNullableString(activeLessonContent.contentMarkdown) ??
                            'No content provided.'}
                        </div>
                      )}

                      {activeLessonContent.type === 'DOCUMENT_PDF' && (
                        <div className="rounded-xl border bg-slate-50 p-4 text-xs space-y-2">
                          <p className="font-medium text-slate-900">
                            Streamed PDF Curriculum Handout
                          </p>
                          {toNullableString(activeLessonContent.streamingUrl) && (
                            <a
                              href={toNullableString(activeLessonContent.streamingUrl) ?? '#'}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center font-semibold text-primary hover:underline"
                            >
                              <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                              Open Pre-Signed S3 PDF Stream
                            </a>
                          )}
                        </div>
                      )}

                      {activeLessonContent.type === 'QUIZ' && parsedActiveQuiz && (
                        <div className="space-y-4" data-testid="student-quiz-runner">
                          {parsedActiveQuiz.proctoringEnabled && (
                            <ExamIntegrityMonitor
                              sectionId={sectionId}
                              lessonId={activeLessonContent.id}
                            />
                          )}

                          {quizResult && (
                            <div
                              data-testid="student-quiz-result-banner"
                              className={`rounded-xl border p-3.5 text-xs ${
                                quizResult.passed
                                  ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
                                  : 'border-amber-200 bg-amber-50 text-amber-950'
                              }`}
                            >
                              <strong>
                                {quizResult.passed ? 'PASSED' : 'NEEDS RETRY'}: Score{' '}
                                {quizResult.attemptScorePercent}%
                              </strong>{' '}
                              (Best: {quizResult.bestQuizScore}% • Attempts:{' '}
                              {quizResult.quizAttemptsCount})
                            </div>
                          )}

                          {parsedActiveQuiz.questions.map((q, idx) => (
                            <div
                              key={q.id}
                              className="rounded-xl border p-3.5 space-y-2.5 text-xs"
                            >
                              <p className="font-semibold text-slate-900">
                                Q{idx + 1}. {q.prompt}{' '}
                                <span className="text-muted-foreground">({q.points} pts)</span>
                              </p>
                              <div className="space-y-1.5">
                                {q.options.map((opt) => (
                                  <label
                                    key={opt.id}
                                    className="flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 hover:bg-slate-50"
                                  >
                                    <input
                                      type="radio"
                                      name={`quiz-q-${q.id}`}
                                      value={opt.id}
                                      checked={quizSelections[q.id] === opt.id}
                                      data-testid={`quiz-option-${q.id}-${opt.id}`}
                                      onChange={() =>
                                        setQuizSelections((prev) => ({
                                          ...prev,
                                          [q.id]: opt.id,
                                        }))
                                      }
                                    />
                                    <span>{opt.text}</span>
                                  </label>
                                ))}
                              </div>
                            </div>
                          ))}

                          <div className="flex justify-end">
                            <Button
                              type="button"
                              disabled={isSubmittingQuiz}
                              data-testid="submit-quiz-attempt-btn"
                              onClick={handleSubmitQuiz}
                            >
                              {isSubmittingQuiz ? 'Scoring Quiz…' : 'Submit Quiz Attempt'}
                            </Button>
                          </div>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                )
              )}

              {/* COURSE ASSIGNMENTS & MULTI-MODAL SUBMISSION STUDIO */}
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <FileCheck2 className="h-5 w-5 text-primary" />
                    Course Assignments &amp; Submission Studio ({assignments.length})
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  {assignments.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No published assignments yet.</p>
                  ) : (
                    <>
                      <div className="grid gap-2.5 sm:grid-cols-2">
                        {assignments.map((asgn) => {
                          const isSelected = selectedAssignment?.id === asgn.id;
                          const effDue = toNullableString(asgn.effectiveDueDate) ?? asgn.dueDate;
                          return (
                            <button
                              key={asgn.id}
                              type="button"
                              data-testid={`student-assignment-card-${asgn.title}`}
                              data-selected={isSelected ? 'true' : 'false'}
                              aria-pressed={isSelected}
                              onClick={() => setSelectedAssignmentId(asgn.id)}
                              className={`rounded-xl border p-3 text-left text-xs transition-all space-y-1.5 ${
                                isSelected
                                  ? 'border-primary bg-sky-50/70 ring-1 ring-primary'
                                  : 'border-slate-200 bg-white hover:bg-slate-50'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-slate-900 flex items-center gap-1.5">
                                  {asgn.isUnlocked ? (
                                    <Unlock className="h-3.5 w-3.5 text-emerald-600" />
                                  ) : (
                                    <Lock
                                      className="h-3.5 w-3.5 text-amber-600"
                                      data-testid={`assignment-locked-icon-${asgn.title}`}
                                    />
                                  )}
                                  {asgn.title}
                                </span>
                                <Badge variant="outline">{asgn.submissionMode}</Badge>
                              </div>
                              <p className="text-[11px] text-muted-foreground">
                                Effective Due: {formatDateTime(effDue)}
                              </p>
                              {asgn.mySubmissionStatus && (
                                <Badge variant="secondary">{asgn.mySubmissionStatus}</Badge>
                              )}
                            </button>
                          );
                        })}
                      </div>

                      {selectedAssignment && (
                        <div
                          className="rounded-xl border p-4 space-y-4"
                          data-testid="active-assignment-workspace"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2 border-b pb-3">
                            <div>
                              <div className="flex items-center gap-2">
                                <h3 className="text-base font-bold text-slate-900">
                                  {selectedAssignment.title}
                                </h3>
                                <Badge variant="outline">
                                  {selectedAssignment.submissionMode}
                                </Badge>
                                <Badge
                                  variant={selectedAssignment.isUnlocked ? 'success' : 'warning'}
                                >
                                  {selectedAssignment.isUnlocked
                                    ? 'Unlocked'
                                    : 'Locked by Prerequisite'}
                                </Badge>
                              </div>
                              <p className="mt-1 text-xs text-muted-foreground">
                                Max Score: <strong>{selectedAssignment.maxScore} pts</strong> •
                                Late Penalty: {selectedAssignment.latePenaltyPerDayPercent}%/day
                              </p>
                            </div>
                            {submissionWorkspace?.gradeRecord?.isPublished && (
                              <Badge
                                variant="success"
                                data-testid="student-published-grade-badge"
                              >
                                Official Score: {submissionWorkspace.gradeRecord.finalScore} /{' '}
                                {selectedAssignment.maxScore}
                              </Badge>
                            )}
                          </div>

                          {selectedAssignment.proctoringEnabled && (
                            <ExamIntegrityMonitor
                              sectionId={sectionId}
                              assignmentId={selectedAssignment.id}
                            />
                          )}

                          <div className="whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-xs text-slate-800">
                            {selectedAssignment.instructionsMarkdown}
                          </div>

                          {selectedAssignment.rubric && (
                            <div className="rounded-lg border bg-slate-50/60 p-3 space-y-1.5 text-xs">
                              <p className="flex items-center gap-1.5 font-semibold text-slate-900">
                                <Scale className="h-3.5 w-3.5 text-primary" />
                                Grading Rubric: {selectedAssignment.rubric.title} (
                                {selectedAssignment.rubric.totalPoints} pts)
                              </p>
                              <div className="flex flex-wrap gap-2">
                                {selectedAssignment.rubric.criteria.map((c) => (
                                  <Badge key={c.id} variant="outline">
                                    {c.title} ({c.maxPoints} pts)
                                  </Badge>
                                ))}
                              </div>
                            </div>
                          )}

                          {/* PUBLISHED INLINE ANNOTATIONS & PEER FEEDBACK (US-026, US-027) */}
                          {latestAttemptAnnotations.length > 0 && (
                            <div
                              data-testid="student-published-annotations"
                              className="rounded-lg border border-sky-200 bg-sky-50/60 p-3 space-y-1.5 text-xs"
                            >
                              <p className="font-semibold text-slate-900">
                                Instructor Inline Annotations ({latestAttemptAnnotations.length})
                              </p>
                              {latestAttemptAnnotations.map((ann) => (
                                <div key={ann.id} className="rounded bg-white px-2.5 py-1.5">
                                  <Badge variant="outline" className="mr-1.5">
                                    {ann.targetType}
                                  </Badge>
                                  <span>{ann.commentText}</span>
                                </div>
                              ))}
                            </div>
                          )}

                          {receivedPeerReviews.length > 0 && (
                            <div
                              data-testid="student-received-peer-reviews"
                              className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 space-y-1.5 text-xs"
                            >
                              <p className="font-semibold text-slate-900">
                                Anonymized Peer Review Feedback ({receivedPeerReviews.length})
                              </p>
                              {receivedPeerReviews.map((pr, idx) => (
                                <div key={idx} className="rounded bg-white px-2.5 py-1.5">
                                  <strong>{pr.anonymousAlias}</strong> (Score:{' '}
                                  {toNullableNumber(pr.totalScore) ?? '—'}):{' '}
                                  {toNullableString(pr.feedbackMarkdown)}
                                </div>
                              ))}
                            </div>
                          )}

                          {!selectedAssignment.isUnlocked ? (
                            <div
                              data-testid="assignment-locked-gate-banner"
                              className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950"
                            >
                              <Lock className="mr-1.5 inline h-4 w-4 text-amber-700" />
                              <strong>Submission Locked:</strong>{' '}
                              {formatPrerequisiteHint(selectedAssignment.unmetPrerequisites) ||
                                'Complete prerequisite curriculum lessons first.'}
                            </div>
                          ) : isLoadingWorkspace ? (
                            <p className="py-4 text-center text-xs text-muted-foreground">
                              Loading personal submission workspace…
                            </p>
                          ) : (
                            <>
                              {selectedAssignment.submissionMode === 'RICH_TEXT' && (
                                <RichTextSubmissionEditor
                                  sectionId={sectionId}
                                  assignment={selectedAssignment}
                                  workspace={submissionWorkspace}
                                  onWorkspaceRefresh={async () => {
                                    await loadAssignmentWorkspace(selectedAssignment.id, true);
                                    await refreshUnlockMap();
                                  }}
                                />
                              )}

                              {(selectedAssignment.submissionMode === 'FILE_UPLOAD' ||
                                selectedAssignment.submissionMode === 'MEDIA_RECORD') && (
                                <DirectMinioUploader
                                  sectionId={sectionId}
                                  assignment={selectedAssignment}
                                  workspace={submissionWorkspace}
                                  onWorkspaceRefresh={async () => {
                                    await loadAssignmentWorkspace(selectedAssignment.id, true);
                                    await refreshUnlockMap();
                                  }}
                                />
                              )}

                              {selectedAssignment.submissionMode === 'GITEA_REPO' && (
                                <GiteaWorkspacePanel
                                  sectionId={sectionId}
                                  assignment={selectedAssignment}
                                  workspace={submissionWorkspace}
                                  onWorkspaceRefresh={async () => {
                                    await loadAssignmentWorkspace(selectedAssignment.id, true);
                                    await refreshUnlockMap();
                                  }}
                                />
                              )}
                            </>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </CardContent>
              </Card>
            </div>
          </div>
        </TabsContent>

        {/* TAB 2: DOUBLE-BLIND PEER REVIEW (US-027) */}
        <TabsContent value="peer-review">
          <StudentPeerReviewPanel sectionId={sectionId} assignments={assignments} />
        </TabsContent>

        {/* TAB 3: EXTENSIONS & GRADE APPEALS (US-028, US-029) */}
        <TabsContent value="tickets">
          <StudentTicketsPanel sectionId={sectionId} assignments={assignments} />
        </TabsContent>

        {/* TAB 4: PERSONAL GRADEBOOK TRANSCRIPT (US-026) */}
        <TabsContent value="transcript">
          <Card data-testid="student-transcript-card">
            <CardHeader>
              <CardTitle className="text-base">Personal Section Gradebook Transcript</CardTitle>
              <CardDescription>
                Weighted official grades, late deductions, and current letter grade.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {gradebook && gradebook.rows[0] ? (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center gap-3">
                    <Badge variant="success" data-testid="student-course-letter-grade">
                      Letter Grade: {toNullableString(gradebook.rows[0].letterGrade) ?? 'IP'}
                    </Badge>
                    <Badge variant="outline" data-testid="student-course-final-score">
                      Course Score:{' '}
                      {toNullableNumber(gradebook.rows[0].courseFinalScore) !== null
                        ? `${toNullableNumber(gradebook.rows[0].courseFinalScore)}%`
                        : 'Pending'}
                    </Badge>
                    <Badge variant="outline">
                      Attendance: {gradebook.rows[0].attendanceRate}%
                    </Badge>
                  </div>

                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Assignment</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Raw</TableHead>
                        <TableHead>Late Penalty</TableHead>
                        <TableHead>Final Score</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {gradebook.rows[0].grades.map((g) => {
                        const col = gradebook.assignments.find(
                          (a) => a.assignmentId === g.assignmentId,
                        );
                        return (
                          <TableRow key={g.assignmentId}>
                            <TableCell className="text-xs font-medium">
                              {col?.title ?? g.assignmentId.slice(0, 8)}
                            </TableCell>
                            <TableCell className="text-xs">
                              {toNullableString(g.status) ?? 'NOT_SUBMITTED'}
                            </TableCell>
                            <TableCell className="text-xs">
                              {toNullableNumber(g.rawScore) ?? '—'}
                            </TableCell>
                            <TableCell className="text-xs">
                              {toNullableNumber(g.latePenaltyApplied) ?? 0}%
                            </TableCell>
                            <TableCell className="text-xs font-bold">
                              {toNullableNumber(g.finalScore) ?? '—'} / {col?.maxScore ?? 100}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              ) : (
                <p className="py-6 text-center text-xs text-muted-foreground">
                  Transcript records will populate once assignments are graded.
                </p>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* TAB 5: CONTEXTUAL Q&A (US-030) */}
        <TabsContent value="forum">
          <ContextualForumPanel
            sectionId={sectionId}
            canModerate={false}
            contextLabel={`${tree.sectionCode} Student Q&A`}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
