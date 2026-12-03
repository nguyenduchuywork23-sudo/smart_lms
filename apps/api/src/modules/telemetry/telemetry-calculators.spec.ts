import { BadRequestException } from '@nestjs/common';
import { CompletionStatus, LessonType } from '@smart-lms/shared';
import {
  calculateSectionAttendanceRate,
  evaluateLessonCompletionState,
  mergeIntervalTuples,
  scoreQuizAttemptServerSide,
  validateAndMergeHeartbeatInterval,
} from './telemetry-calculators.util';

describe('telemetry-calculators.util (US-020 & US-021 Anti-Fast-Forward & Attendance)', () => {
  it('merges overlapping playback intervals accurately ([[0,15],[10,30],[100,115]] -> 45s)', () => {
    const merged = mergeIntervalTuples([
      [0, 15],
      [10, 30],
      [100, 115],
    ]);

    expect(merged).toEqual([
      [0, 30],
      [100, 115],
    ]);

    const res = validateAndMergeHeartbeatInterval(
      [[0, 15], [100, 115]],
      115,
      {
        startSec: 10,
        endSec: 30,
        currentPosSec: 30,
        playbackRate: 1.25,
      },
      600,
    );

    expect(res.watchedSeconds).toBe(45);
    expect(res.watchPercent).toBe(7.5);
    expect(res.maxPositionSec).toBe(115);
  });

  it('rejects spoofed fast-forward jump (0 -> 600s in 1 heartbeat) and playbackRate > 2.0x', () => {
    expect(() =>
      validateAndMergeHeartbeatInterval(
        [],
        0,
        {
          startSec: 0,
          endSec: 600,
          currentPosSec: 600,
          playbackRate: 1.0,
        },
        600,
      ),
    ).toThrow(BadRequestException);

    expect(() =>
      validateAndMergeHeartbeatInterval(
        [],
        0,
        {
          startSec: 0,
          endSec: 15,
          currentPosSec: 15,
          playbackRate: 2.5,
        },
        600,
      ),
    ).toThrow(BadRequestException);
  });

  it('scores QUIZ submissions server-side and evaluates lesson completion & section attendanceRate', () => {
    const quizSchema = {
      questions: [
        { id: 'q1', points: 6, correctOptionIds: ['opt-1'] },
        { id: 'q2', points: 4, correctOptionIds: ['opt-2', 'opt-3'] },
      ],
    };

    const scored = scoreQuizAttemptServerSide(quizSchema, [
      { questionId: 'q1', selectedOptionIds: ['opt-1'] },
      { questionId: 'q2', selectedOptionIds: ['opt-2'] },
    ]);

    expect(scored.scorePercent).toBe(60);
    expect(scored.earnedPoints).toBe(6);
    expect(scored.totalPoints).toBe(10);

    const quizCompleted = evaluateLessonCompletionState({
      lessonType: LessonType.QUIZ,
      requiredWatchPercent: 85,
      minPassScore: 80,
      hasMediaAsset: false,
      watchPercent: 0,
      bestQuizScore: 90,
    });
    expect(quizCompleted).toEqual({
      completionStatus: CompletionStatus.COMPLETED,
      attendanceCredited: true,
    });

    expect(calculateSectionAttendanceRate(4, 3)).toBe(75);
    expect(calculateSectionAttendanceRate(0, 0)).toBe(0);
  });
});
