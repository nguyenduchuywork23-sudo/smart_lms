'use client';

import * as React from 'react';
import { Download, Mic, ShieldCheck, Square, UploadCloud } from 'lucide-react';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest } from '@/lib/api-client';
import { computeBlobSha256Hex, uploadToMinioPresignedUrl } from '@/lib/sha256-client';
import { toNullableString } from '@/lib/curriculum-helpers';
import { formatDateTime } from '@/lib/utils';
import { useToast } from '@/components/ui/toast-provider';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';

export interface DirectMinioUploaderProps {
  sectionId: string;
  assignment: ApiSchemas['AssignmentResponseDto'];
  workspace: ApiSchemas['FullSubmissionWorkspaceDto'] | null;
  onWorkspaceRefresh: () => Promise<void>;
}

export function DirectMinioUploader({
  sectionId,
  assignment,
  workspace,
  onWorkspaceRefresh,
}: DirectMinioUploaderProps): React.ReactElement {
  const { pushToast } = useToast();

  const [selectedFile, setSelectedFile] = React.useState<File | null>(null);
  const [computedSha256, setComputedSha256] = React.useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = React.useState<number | null>(null);
  const [isUploading, setIsUploading] = React.useState<boolean>(false);

  // Optional MediaRecorder state when mode === MEDIA_RECORD
  const [isRecording, setIsRecording] = React.useState<boolean>(false);
  const recorderRef = React.useRef<MediaRecorder | null>(null);
  const chunksRef = React.useRef<BlobPart[]>([]);

  const handleCandidateBlob = async (file: File): Promise<void> => {
    const maxBytes = assignment.maxFileSizeMb * 1024 * 1024;
    if (file.size > maxBytes) {
      pushToast({
        title: 'File Too Large',
        description: `Exceeds assignment ceiling of ${assignment.maxFileSizeMb} MB.`,
        variant: 'destructive',
      });
      return;
    }

    if (
      assignment.allowedMimeTypes.length > 0 &&
      file.type &&
      !assignment.allowedMimeTypes.some(
        (allowed) => allowed.toLowerCase() === file.type.toLowerCase(),
      )
    ) {
      pushToast({
        title: 'MIME Type Not Allowed',
        description: `Permitted types: ${assignment.allowedMimeTypes.join(', ')}`,
        variant: 'destructive',
      });
      return;
    }

    setSelectedFile(file);
    const hex = await computeBlobSha256Hex(file);
    setComputedSha256(hex);
  };

  const startMediaCapture = async (): Promise<void> => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      chunksRef.current = [];
      const recorder = new MediaRecorder(stream, { mimeType: 'audio/webm' });
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, { type: 'audio/webm' });
        const file = new File([blob], `recording-${Date.now()}.webm`, {
          type: 'audio/webm',
        });
        await handleCandidateBlob(file);
      };
      recorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
    } catch {
      pushToast({
        title: 'Microphone Unavailable',
        description: 'Use the file selector below to upload pre-recorded media.',
        variant: 'destructive',
      });
    }
  };

  const stopMediaCapture = (): void => {
    recorderRef.current?.stop();
    setIsRecording(false);
  };

  const handleUploadAndCommit = async (): Promise<void> => {
    if (!selectedFile || !computedSha256) return;

    setIsUploading(true);
    setUploadProgress(1);
    try {
      const mimeType =
        selectedFile.type ||
        (assignment.submissionMode === 'MEDIA_RECORD' ? 'audio/webm' : 'application/pdf');

      const presigned = await apiClientRequest<ApiSchemas['PresignUploadResponseDto']>(
        '/storage/presign-upload',
        {
          method: 'POST',
          body: {
            context: 'SUBMISSION',
            sectionId,
            targetId: assignment.id,
            fileName: selectedFile.name,
            mimeType,
            fileSize: selectedFile.size,
            sha256: computedSha256,
          },
        },
      );

      await uploadToMinioPresignedUrl({
        uploadUrl: presigned.uploadUrl,
        blob: selectedFile,
        mimeType,
        sha256Hex: computedSha256,
        onProgress: (pct) => setUploadProgress(pct),
      });

      const attempt = await apiClientRequest<ApiSchemas['SubmissionAttemptDetailDto']>(
        `/sections/${sectionId}/assignments/${assignment.id}/submit-file`,
        {
          method: 'POST',
          body: {
            minioKey: presigned.minioKey,
            fileName: selectedFile.name,
            mimeType,
            fileSize: selectedFile.size,
            sha256: computedSha256,
            mode:
              assignment.submissionMode === 'MEDIA_RECORD' ? 'MEDIA_RECORD' : 'FILE_UPLOAD',
          },
        },
      );

      setSelectedFile(null);
      setComputedSha256(null);
      setUploadProgress(100);
      await onWorkspaceRefresh();

      // Poll once after 1.2s so background BullMQ submission-integrity worker checkmark updates live
      window.setTimeout(() => {
        void onWorkspaceRefresh();
      }, 1200);

      pushToast({
        title: `Direct S3 Attempt #${attempt.attemptNumber} Committed`,
        description: `Verified object ${presigned.minioKey.split('/').pop()}`,
        variant: 'success',
      });
    } catch (err: unknown) {
      setUploadProgress(null);
      const msg = err instanceof Error ? err.message : 'Direct S3 submission failed';
      pushToast({ title: 'Upload Failed', description: msg, variant: 'destructive' });
    } finally {
      setIsUploading(false);
    }
  };

  const attemptsUsed = workspace?.latestAttemptNumber ?? 0;
  const maxAttemptsReached = attemptsUsed >= assignment.maxAttempts;

  return (
    <div className="space-y-4" data-testid="direct-minio-uploader">
      <div className="rounded-xl border-2 border-dashed border-slate-300 bg-slate-50/70 p-5 text-center space-y-3">
        <UploadCloud className="mx-auto h-8 w-8 text-primary" />
        <div>
          <p className="text-sm font-semibold text-slate-900">
            Zero-Proxy Direct-to-MinIO S3 Upload ({assignment.submissionMode})
          </p>
          <p className="text-xs text-muted-foreground">
            Allowed: {assignment.allowedMimeTypes.join(', ')} • Max {assignment.maxFileSizeMb} MB •
            Attempts {attemptsUsed}/{assignment.maxAttempts}
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-center gap-2">
          <input
            type="file"
            accept={assignment.allowedMimeTypes.join(',')}
            disabled={maxAttemptsReached || isUploading}
            data-testid="direct-minio-file-input"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleCandidateBlob(f);
            }}
            className="text-xs file:mr-3 file:rounded-md file:border-0 file:bg-primary file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-primary-foreground"
          />

          {assignment.submissionMode === 'MEDIA_RECORD' && (
            <Button
              type="button"
              size="sm"
              variant={isRecording ? 'destructive' : 'outline'}
              onClick={isRecording ? stopMediaCapture : startMediaCapture}
            >
              {isRecording ? (
                <>
                  <Square className="mr-1.5 h-3.5 w-3.5" />
                  Stop Recording
                </>
              ) : (
                <>
                  <Mic className="mr-1.5 h-3.5 w-3.5" />
                  Record Audio
                </>
              )}
            </Button>
          )}
        </div>

        {selectedFile && computedSha256 && (
          <div className="mx-auto max-w-xl rounded-lg border bg-white p-3 text-left text-xs space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-900">{selectedFile.name}</span>
              <Badge variant="outline">{Math.max(1, Math.round(selectedFile.size / 1024))} KB</Badge>
            </div>
            <p className="font-mono text-[11px] text-slate-600 break-all" data-testid="uploader-computed-sha256">
              WebCrypto SHA-256: {computedSha256}
            </p>
            {uploadProgress !== null && (
              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
                <div
                  className="h-full bg-primary transition-all"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
            )}
            <div className="flex justify-end">
              <Button
                type="button"
                size="sm"
                disabled={isUploading || maxAttemptsReached}
                data-testid="direct-minio-commit-btn"
                onClick={handleUploadAndCommit}
              >
                {isUploading ? `Uploading (${uploadProgress ?? 0}%)…` : 'Upload to MinIO & Commit'}
              </Button>
            </div>
          </div>
        )}
      </div>

      {workspace && workspace.attempts.length > 0 && (
        <div className="space-y-2 rounded-xl border bg-slate-50 p-3.5" data-testid="file-attempts-list">
          <p className="text-xs font-semibold text-slate-900">
            Verified S3 Artifact Receipts
          </p>
          {workspace.attempts.map((att) => {
            const sha = toNullableString(att.sha256);
            const fname = toNullableString(att.fileName) ?? `Attempt #${att.attemptNumber}`;
            const dlUrl = toNullableString(att.downloadUrl);
            return (
              <div
                key={att.id}
                data-testid={`file-attempt-receipt-${att.attemptNumber}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-white px-3 py-2 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="success">Attempt #{att.attemptNumber}</Badge>
                  <span className="font-medium text-slate-900">{fname}</span>
                  <span className="font-mono text-[11px] text-slate-600">
                    {sha ? `${sha.slice(0, 16)}…` : '—'}
                  </span>
                  {att.checksumVerified ? (
                    <Badge variant="success" data-testid={`checksum-verified-badge-${att.attemptNumber}`}>
                      <ShieldCheck className="mr-1 h-3 w-3" />
                      SHA-256 Verified
                    </Badge>
                  ) : (
                    <Badge variant="secondary">Integrity Queued</Badge>
                  )}
                </div>
                <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                  <span>{formatDateTime(att.submittedAt)}</span>
                  {dlUrl && (
                    <a
                      href={dlUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center text-primary hover:underline"
                    >
                      <Download className="mr-1 h-3 w-3" />
                      Download
                    </a>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
