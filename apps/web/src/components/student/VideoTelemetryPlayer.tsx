'use client';

import * as React from 'react';
import { Activity, CheckCircle2, PlayCircle } from 'lucide-react';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/components/ui/toast-provider';

export interface VideoTelemetryPlayerProps {
  sectionId: string;
  lessonId: string;
  streamingUrl: string | null;
  mediaDurationSec: number;
  requiredWatchPercent: number;
  initialWatchedSeconds: number;
  initialMaxPositionSec: number;
  initialWatchPercent: number;
  initialAttendanceCredited: boolean;
  onTelemetryUpdated?: (
    telemetry: ApiSchemas['HeartbeatTelemetryResponseDto'],
  ) => void | Promise<void>;
}

export function VideoTelemetryPlayer({
  sectionId,
  lessonId,
  streamingUrl,
  mediaDurationSec,
  requiredWatchPercent,
  initialWatchedSeconds,
  initialMaxPositionSec,
  initialWatchPercent,
  initialAttendanceCredited,
  onTelemetryUpdated,
}: VideoTelemetryPlayerProps): React.ReactElement {
  const { pushToast } = useToast();
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const lastReportedPosRef = React.useRef<number>(initialMaxPositionSec);

  const [watchedSeconds, setWatchedSeconds] = React.useState<number>(initialWatchedSeconds);
  const [maxPositionSec, setMaxPositionSec] = React.useState<number>(initialMaxPositionSec);
  const [watchPercent, setWatchPercent] = React.useState<number>(initialWatchPercent);
  const [attendanceCredited, setAttendanceCredited] = React.useState<boolean>(
    initialAttendanceCredited,
  );
  const [isSendingHeartbeat, setIsSendingHeartbeat] = React.useState<boolean>(false);

  const effectiveDuration = mediaDurationSec > 0 ? mediaDurationSec : 60;

  const transmitHeartbeat = React.useCallback(
    async (startSec: number, endSec: number, playbackRate: number): Promise<void> => {
      if (endSec <= startSec) return;
      const safeSpan = Math.min(30, endSec - startSec);
      const boundedEnd = Math.min(effectiveDuration, Math.round(startSec + safeSpan));
      const boundedStart = Math.max(0, Math.round(startSec));
      if (boundedEnd <= boundedStart) return;

      setIsSendingHeartbeat(true);
      try {
        const res = await apiClientRequest<ApiSchemas['HeartbeatTelemetryResponseDto']>(
          `/sections/${sectionId}/lessons/${lessonId}/heartbeat`,
          {
            method: 'POST',
            body: {
              startSec: boundedStart,
              endSec: boundedEnd,
              currentPosSec: boundedEnd,
              playbackRate: Math.min(2, Math.max(0.25, playbackRate)),
            },
          },
        );
        lastReportedPosRef.current = res.maxPositionSec;
        setWatchedSeconds(res.watchedSeconds);
        setMaxPositionSec(res.maxPositionSec);
        setWatchPercent(res.watchPercent);
        setAttendanceCredited(res.attendanceCredited);
        await onTelemetryUpdated?.(res);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Telemetry heartbeat rejected';
        pushToast({ title: 'Telemetry Sync Warning', description: msg, variant: 'destructive' });
      } finally {
        setIsSendingHeartbeat(false);
      }
    },
    [effectiveDuration, lessonId, onTelemetryUpdated, pushToast, sectionId],
  );

  // Periodic 15-second heartbeat while HTML5 video is actively playing
  React.useEffect(() => {
    const timer = window.setInterval(() => {
      const el = videoRef.current;
      if (!el || el.paused || el.ended) return;
      if (el.playbackRate > 2) {
        el.playbackRate = 2;
      }
      const current = Math.floor(el.currentTime);
      const prev = Math.floor(lastReportedPosRef.current);
      if (current > prev && current - prev <= 40) {
        void transmitHeartbeat(prev, current, el.playbackRate || 1);
      }
    }, 15_000);

    return () => window.clearInterval(timer);
  }, [transmitHeartbeat]);

  const handleRecordNextSegment = async (): Promise<void> => {
    const start = Math.min(effectiveDuration, Math.floor(maxPositionSec));
    const end = Math.min(effectiveDuration, start + 30);
    if (end <= start) {
      await transmitHeartbeat(Math.max(0, effectiveDuration - 15), effectiveDuration, 1);
      return;
    }
    await transmitHeartbeat(start, end, 1);
  };

  return (
    <div className="space-y-3 rounded-xl border bg-slate-950 p-4 text-slate-100" data-testid="video-telemetry-player">
      {streamingUrl ? (
        <video
          ref={videoRef}
          src={streamingUrl}
          controls
          preload="metadata"
          className="aspect-video w-full rounded-lg bg-black"
          onLoadedMetadata={() => {
            if (videoRef.current && initialMaxPositionSec > 0) {
              videoRef.current.currentTime = Math.min(
                initialMaxPositionSec,
                videoRef.current.duration || initialMaxPositionSec,
              );
            }
          }}
          onRateChange={() => {
            if (videoRef.current && videoRef.current.playbackRate > 2) {
              videoRef.current.playbackRate = 2;
            }
          }}
        />
      ) : (
        <div className="flex aspect-video w-full items-center justify-center rounded-lg border border-slate-800 bg-slate-900 text-xs text-slate-400">
          <PlayCircle className="mr-2 h-5 w-5 text-sky-400" />
          MinIO Range Stream Ready ({effectiveDuration}s lecture segment)
        </div>
      )}

      <div className="space-y-2 rounded-lg bg-slate-900 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-sky-400" />
            <span>
              Verified Watch Progress:{' '}
              <strong data-testid="video-watch-percent-value">{watchPercent}%</strong> (
              {watchedSeconds}s / {effectiveDuration}s • Resume @ {maxPositionSec}s)
            </span>
          </div>
          <div className="flex items-center gap-2">
            {attendanceCredited ? (
              <Badge variant="success" data-testid="video-attendance-credited-badge">
                <CheckCircle2 className="mr-1 h-3.5 w-3.5" />
                Attendance Credited (≥ {requiredWatchPercent}%)
              </Badge>
            ) : (
              <Badge variant="secondary">Target ≥ {requiredWatchPercent}%</Badge>
            )}
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={isSendingHeartbeat}
              data-testid="video-sync-heartbeat-btn"
              onClick={handleRecordNextSegment}
            >
              {isSendingHeartbeat ? 'Syncing…' : 'Sync 30s Watch Heartbeat'}
            </Button>
          </div>
        </div>

        <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
          <div
            className="h-full bg-emerald-500 transition-all duration-300"
            style={{ width: `${Math.min(100, watchPercent)}%` }}
          />
        </div>
      </div>
    </div>
  );
}
