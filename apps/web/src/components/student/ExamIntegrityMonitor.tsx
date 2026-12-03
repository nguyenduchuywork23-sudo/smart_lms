'use client';

import * as React from 'react';
import { Camera, EyeOff, ShieldAlert } from 'lucide-react';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest } from '@/lib/api-client';
import { computeBlobSha256Hex, uploadToMinioPresignedUrl } from '@/lib/sha256-client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

export interface ExamIntegrityMonitorProps {
  sectionId: string;
  lessonId?: string;
  assignmentId?: string;
}

function buildFallbackJpegBlob(): Promise<Blob> {
  return new Promise((resolve) => {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 120;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, 160, 120);
      ctx.fillStyle = '#38bdf8';
      ctx.font = '12px monospace';
      ctx.fillText('PROCTOR_SNAPSHOT', 14, 62);
    }
    canvas.toBlob(
      (b) => {
        if (b) {
          resolve(b);
        } else {
          // Valid minimal JPEG SOI..EOI bytes
          resolve(
            new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9])], {
              type: 'image/jpeg',
            }),
          );
        }
      },
      'image/jpeg',
      0.75,
    );
  });
}

export function ExamIntegrityMonitor({
  sectionId,
  lessonId,
  assignmentId,
}: ExamIntegrityMonitorProps): React.ReactElement {
  const sessionTokenRef = React.useRef<string>(
    `proc-${(lessonId ?? assignmentId ?? 'sec').slice(0, 8)}-${Date.now().toString(36)}`,
  );
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const streamRef = React.useRef<MediaStream | null>(null);

  const [tabSwitchCount, setTabSwitchCount] = React.useState<number>(0);
  const [currentSeverity, setCurrentSeverity] = React.useState<string>('LOW');
  const [snapshotsSent, setSnapshotsSent] = React.useState<number>(0);
  const [webcamActive, setWebcamActive] = React.useState<boolean>(false);

  const reportEvent = React.useCallback(
    async (
      eventType:
        | 'TAB_BLUR'
        | 'VISIBILITY_HIDDEN'
        | 'FULLSCREEN_EXIT'
        | 'WEBCAM_SNAPSHOT'
        | 'WEBCAM_MISSING',
      nextSwitchCount: number,
      snapshotMinioKey?: string,
      snapshotSha256?: string,
    ): Promise<void> => {
      try {
        const res = await apiClientRequest<
          ApiSchemas['IntegrityEventRecordedResponseDto']
        >(`/sections/${sectionId}/integrity/events`, {
          method: 'POST',
          body: {
            ...(lessonId ? { lessonId } : {}),
            ...(assignmentId ? { assignmentId } : {}),
            sessionToken: sessionTokenRef.current,
            eventType,
            tabSwitchCount: nextSwitchCount,
            ...(snapshotMinioKey ? { snapshotMinioKey } : {}),
            ...(snapshotSha256 ? { snapshotSha256 } : {}),
          },
        });
        setTabSwitchCount(res.tabSwitchCount);
        setCurrentSeverity(res.severity);
      } catch {
        // Non-blocking telemetry
      }
    },
    [assignmentId, lessonId, sectionId],
  );

  const captureAndUploadSnapshot = React.useCallback(async (): Promise<void> => {
    let blob: Blob | null = null;
    const vid = videoRef.current;
    if (vid && vid.videoWidth > 0 && vid.videoHeight > 0) {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 240;
      const ctx = canvas.getContext('2d');
      ctx?.drawImage(vid, 0, 0, 320, 240);
      blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.72),
      );
    }
    if (!blob) {
      blob = await buildFallbackJpegBlob();
    }

    try {
      const sha256Hex = await computeBlobSha256Hex(blob);
      const presigned = await apiClientRequest<ApiSchemas['PresignUploadResponseDto']>(
        '/storage/presign-upload',
        {
          method: 'POST',
          body: {
            context: 'PROCTORING_SNAPSHOT',
            sectionId,
            ...(lessonId ? { targetId: lessonId } : assignmentId ? { targetId: assignmentId } : {}),
            fileName: `snapshot-${Date.now()}.jpg`,
            mimeType: 'image/jpeg',
            fileSize: blob.size,
            sha256: sha256Hex,
          },
        },
      );

      await uploadToMinioPresignedUrl({
        uploadUrl: presigned.uploadUrl,
        blob,
        mimeType: 'image/jpeg',
        sha256Hex,
      });

      await reportEvent(
        'WEBCAM_SNAPSHOT',
        tabSwitchCount,
        presigned.minioKey,
        sha256Hex,
      );
      setSnapshotsSent((c) => c + 1);
    } catch {
      // Non-blocking snapshot fallback
    }
  }, [assignmentId, lessonId, reportEvent, sectionId, tabSwitchCount]);

  // Initialize webcam stream on mount
  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          await reportEvent('WEBCAM_MISSING', 0);
          return;
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: 320, height: 240 },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        setWebcamActive(true);
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
        }
      } catch {
        if (!cancelled) {
          setWebcamActive(false);
          await reportEvent('WEBCAM_MISSING', 0);
        }
      }
    })();

    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, [reportEvent]);

  // Track visibilitychange & blur focus switches
  React.useEffect(() => {
    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') {
        setTabSwitchCount((prev) => {
          const next = prev + 1;
          void reportEvent('VISIBILITY_HIDDEN', next);
          return next;
        });
      }
    };
    const onBlur = (): void => {
      setTabSwitchCount((prev) => {
        const next = prev + 1;
        void reportEvent('TAB_BLUR', next);
        return next;
      });
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
    };
  }, [reportEvent]);

  return (
    <div
      data-testid="exam-integrity-monitor"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50/90 p-3 text-xs text-amber-950"
    >
      <div className="flex items-center gap-3">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="h-12 w-16 rounded border bg-slate-900 object-cover"
        />
        <div className="space-y-0.5">
          <p className="flex items-center gap-1.5 font-semibold">
            <ShieldAlert className="h-4 w-4 text-amber-700" />
            Proctored Session Active ({webcamActive ? 'Webcam Live' : 'Camera Fallback'})
          </p>
          <p className="text-[11px] text-amber-800">
            Focus Switches:{' '}
            <strong data-testid="proctoring-tab-switch-count">{tabSwitchCount}</strong> • S3
            Snapshots:{' '}
            <strong data-testid="proctoring-snapshot-count">{snapshotsSent}</strong>
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <Badge
          variant={
            currentSeverity === 'CRITICAL' || currentSeverity === 'HIGH'
              ? 'destructive'
              : 'secondary'
          }
          data-testid="proctoring-severity-badge"
        >
          Risk: {currentSeverity}
        </Badge>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 text-[11px]"
          data-testid="proctoring-capture-snapshot-btn"
          onClick={() => void captureAndUploadSnapshot()}
        >
          <Camera className="mr-1 h-3 w-3" />
          Sync Snapshot
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 text-[11px]"
          data-testid="proctoring-simulate-blur-btn"
          onClick={() => {
            const next = tabSwitchCount + 1;
            void reportEvent('TAB_BLUR', next);
          }}
        >
          <EyeOff className="mr-1 h-3 w-3" />
          Log Focus Check
        </Button>
      </div>
    </div>
  );
}
