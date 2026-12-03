'use client';

import * as React from 'react';
import { TicketCheck, UploadCloud } from 'lucide-react';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest } from '@/lib/api-client';
import { computeBlobSha256Hex, uploadToMinioPresignedUrl } from '@/lib/sha256-client';
import { toNullableNumber, toNullableString } from '@/lib/curriculum-helpers';
import { formatDateTime } from '@/lib/utils';
import { useToast } from '@/components/ui/toast-provider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export interface StudentTicketsPanelProps {
  sectionId: string;
  assignments: ApiSchemas['AssignmentResponseDto'][];
}

export function StudentTicketsPanel({
  sectionId,
  assignments,
}: StudentTicketsPanelProps): React.ReactElement {
  const { pushToast } = useToast();
  const [tickets, setTickets] = React.useState<ApiSchemas['TicketItemResponseDto'][]>([]);
  const [ticketType, setTicketType] = React.useState<'DEADLINE_EXTENSION' | 'GRADE_APPEAL'>(
    'DEADLINE_EXTENSION',
  );
  const [assignmentId, setAssignmentId] = React.useState<string>(assignments[0]?.id ?? '');
  const [extensionDays, setExtensionDays] = React.useState<string>('3');
  const [reasonMarkdown, setReasonMarkdown] = React.useState<string>('');
  const [evidenceKey, setEvidenceKey] = React.useState<string>('');
  const [evidenceSha, setEvidenceSha] = React.useState<string>('');
  const [evidenceMime, setEvidenceMime] = React.useState<string>('');
  const [isSubmitting, setIsSubmitting] = React.useState<boolean>(false);

  const loadTickets = React.useCallback(async (): Promise<void> => {
    try {
      const list = await apiClientRequest<ApiSchemas['TicketItemResponseDto'][]>(
        `/sections/${sectionId}/tickets`,
      );
      setTickets(list);
    } catch {
      setTickets([]);
    }
  }, [sectionId]);

  React.useEffect(() => {
    void loadTickets();
  }, [loadTickets]);

  const handleEvidenceUpload = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ): Promise<void> => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const sha256Hex = await computeBlobSha256Hex(file);
      const mimeType = file.type || 'application/pdf';
      const presigned = await apiClientRequest<ApiSchemas['PresignUploadResponseDto']>(
        '/storage/presign-upload',
        {
          method: 'POST',
          body: {
            context: 'TICKET_EVIDENCE',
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
      });
      setEvidenceKey(presigned.minioKey);
      setEvidenceSha(sha256Hex);
      setEvidenceMime(mimeType);
      pushToast({ title: 'Supporting S3 Evidence Uploaded', variant: 'success' });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Evidence upload failed';
      pushToast({ title: 'Evidence Upload Error', description: msg, variant: 'destructive' });
    }
  };

  const handleSubmitTicket = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!assignmentId || reasonMarkdown.trim().length < 5) return;
    setIsSubmitting(true);
    try {
      const targetAsgn = assignments.find((a) => a.id === assignmentId);
      const body: Record<string, unknown> = {
        type: ticketType,
        assignmentId,
        reasonMarkdown: reasonMarkdown.trim(),
        ...(evidenceKey ? { evidenceMinioKey: evidenceKey } : {}),
        ...(evidenceSha ? { evidenceSha256: evidenceSha } : {}),
        ...(evidenceMime ? { evidenceMimeType: evidenceMime } : {}),
      };

      if (ticketType === 'DEADLINE_EXTENSION') {
        const baseDue = targetAsgn ? new Date(targetAsgn.dueDate).getTime() : Date.now();
        const days = Math.max(1, Number(extensionDays) || 3);
        body.requestedDueDate = new Date(
          Math.max(Date.now(), baseDue) + days * 86_400_000,
        ).toISOString();
      } else {
        const myWs = await apiClientRequest<ApiSchemas['FullSubmissionWorkspaceDto']>(
          `/sections/${sectionId}/assignments/${assignmentId}/my-submission`,
        );
        if (myWs.gradeRecord?.id) {
          body.gradeRecordId = myWs.gradeRecord.id;
        }
      }

      const created = await apiClientRequest<ApiSchemas['TicketItemResponseDto']>(
        `/sections/${sectionId}/tickets`,
        {
          method: 'POST',
          body,
        },
      );
      setReasonMarkdown('');
      setEvidenceKey('');
      await loadTickets();
      pushToast({
        title: `Ticket ${created.ticketCode} Submitted`,
        description: `Status: ${created.status}`,
        variant: 'success',
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Ticket creation failed';
      pushToast({ title: 'Ticket Error', description: msg, variant: 'destructive' });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="grid gap-6 lg:grid-cols-12" data-testid="student-tickets-panel">
      <Card className="lg:col-span-5">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <TicketCheck className="h-4 w-4 text-primary" />
            Submit Extension or Grade Appeal
          </CardTitle>
          <CardDescription>
            Zero-contact workflow tracked in PostgreSQL with non-repudiable S3 evidence.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmitTicket} className="space-y-3 text-xs">
            <div className="space-y-1">
              <Label className="text-xs">Request Type</Label>
              <select
                value={ticketType}
                onChange={(e) =>
                  setTicketType(e.target.value as 'DEADLINE_EXTENSION' | 'GRADE_APPEAL')
                }
                data-testid="student-ticket-type-select"
                className="flex h-9 w-full rounded-md border px-2.5 text-xs"
              >
                <option value="DEADLINE_EXTENSION">DEADLINE_EXTENSION</option>
                <option value="GRADE_APPEAL">GRADE_APPEAL (Published Grade)</option>
              </select>
            </div>

            <div className="space-y-1">
              <Label className="text-xs">Target Assignment</Label>
              <select
                value={assignmentId}
                onChange={(e) => setAssignmentId(e.target.value)}
                data-testid="student-ticket-assignment-select"
                className="flex h-9 w-full rounded-md border px-2.5 text-xs"
              >
                {assignments.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.title}
                  </option>
                ))}
              </select>
            </div>

            {ticketType === 'DEADLINE_EXTENSION' && (
              <div className="space-y-1">
                <Label className="text-xs">Extension Days Requested</Label>
                <Input
                  type="number"
                  min={1}
                  max={30}
                  value={extensionDays}
                  onChange={(e) => setExtensionDays(e.target.value)}
                  data-testid="student-ticket-days-input"
                />
              </div>
            )}

            <div className="space-y-1">
              <Label className="text-xs">Justification (Markdown)</Label>
              <textarea
                rows={3}
                value={reasonMarkdown}
                onChange={(e) => setReasonMarkdown(e.target.value)}
                placeholder="Provide detailed academic or medical justification…"
                data-testid="student-ticket-reason-input"
                className="w-full rounded-md border p-2 text-xs"
              />
            </div>

            <div className="rounded-lg border bg-slate-50 p-2.5 space-y-1.5">
              <Label className="flex items-center gap-1 text-xs">
                <UploadCloud className="h-3.5 w-3.5 text-primary" />
                Supporting Evidence (PDF/Image → lms-tickets)
              </Label>
              <input
                type="file"
                accept="application/pdf,image/png,image/jpeg"
                data-testid="ticket-evidence-file-input"
                onChange={handleEvidenceUpload}
                className="text-xs"
              />
              {evidenceKey && (
                <p className="text-[11px] text-emerald-700" data-testid="ticket-evidence-uploaded">
                  Uploaded: {evidenceKey.split('/').pop()}
                </p>
              )}
            </div>

            <Button
              type="submit"
              className="w-full"
              disabled={isSubmitting || reasonMarkdown.trim().length < 5}
              data-testid="submit-student-ticket-btn"
            >
              {isSubmitting ? 'Submitting…' : 'Submit Official Ticket'}
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card className="lg:col-span-7">
        <CardHeader>
          <CardTitle className="text-base">My Ticket Resolution Timeline</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2.5">
          {tickets.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">
              No extension or grade appeal tickets filed yet.
            </p>
          ) : (
            tickets.map((t) => (
              <div
                key={t.id}
                data-testid={`student-ticket-card-${t.ticketCode}`}
                className="rounded-lg border p-3 space-y-1.5 text-xs"
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono font-bold">{t.ticketCode}</span>
                  <div className="flex items-center gap-1.5">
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
                  </div>
                </div>
                <p className="text-slate-700">{t.reasonMarkdown}</p>
                {toNullableNumber(t.adjustedScore) !== null && (
                  <p className="font-semibold text-emerald-700">
                    Score Updated: {toNullableNumber(t.previousScore)} →{' '}
                    {toNullableNumber(t.adjustedScore)}
                  </p>
                )}
                {toNullableString(t.resolutionNote) && (
                  <p className="text-[11px] text-muted-foreground">
                    Resolution: {toNullableString(t.resolutionNote)} (
                    {formatDateTime(toNullableString(t.resolvedAt) ?? t.createdAt)})
                  </p>
                )}
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  );
}
