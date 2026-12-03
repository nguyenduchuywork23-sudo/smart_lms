'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { CheckCircle2, ExternalLink, Gavel, TicketCheck } from 'lucide-react';
import { TicketStatus } from '@smart-lms/shared';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest, ClientApiError } from '@/lib/api-client';
import { formatDateTime } from '@/lib/utils';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useToast } from '@/components/ui/toast-provider';

interface AdminTicketsPanelProps {
  initialTickets: ApiSchemas['AdminTicketResponseDto'][];
}

export function AdminTicketsPanel({
  initialTickets,
}: AdminTicketsPanelProps): React.ReactElement {
  const router = useRouter();
  const { pushToast } = useToast();
  const [tickets, setTickets] = React.useState(initialTickets);
  const [reviewing, setReviewing] = React.useState<ApiSchemas['AdminTicketResponseDto'] | null>(
    null,
  );
  const [decision, setDecision] = React.useState<'APPROVED' | 'REJECTED'>('APPROVED');
  const [dueDateInput, setDueDateInput] = React.useState<string>('');
  const [resolutionNote, setResolutionNote] = React.useState<string>(
    'Approved under institutional medical/official leave policy.',
  );
  const [submitting, setSubmitting] = React.useState<boolean>(false);

  const openAdjudicateModal = (ticket: ApiSchemas['AdminTicketResponseDto']): void => {
    setReviewing(ticket);
    setDecision('APPROVED');
    setDueDateInput(ticket.requestedDueDate ?? '');
    setResolutionNote('Approved under institutional medical/official leave policy.');
  };

  const handleOpenEvidence = async (minioKey: string): Promise<void> => {
    try {
      const res = await apiClientRequest<{ downloadUrl: string }>(
        `/storage/presign-download?bucket=lms-tickets&objectKey=${encodeURIComponent(minioKey)}`,
      );
      window.open(res.downloadUrl, '_blank', 'noopener,noreferrer');
    } catch (err: unknown) {
      pushToast({
        title: 'Evidence Access Error',
        description: err instanceof ClientApiError ? err.message : 'Unable to presign S3 download',
        variant: 'destructive',
      });
    }
  };

  const handleOverrideSubmit = async (): Promise<void> => {
    if (!reviewing) return;
    setSubmitting(true);
    try {
      const updated = await apiClientRequest<ApiSchemas['AdminTicketResponseDto']>(
        `/admin/tickets/${reviewing.id}/override`,
        {
          method: 'PATCH',
          body: {
            decision,
            ...(dueDateInput.trim()
              ? { requestedDueDate: new Date(dueDateInput).toISOString() }
              : {}),
            resolutionNote,
          },
        },
      );
      setTickets((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
      setReviewing(null);
      pushToast({
        title: `Ticket ${updated.ticketCode} ${updated.status}`,
        description: 'Submission effectiveDueDate & AuditLog updated transactionally.',
        variant: 'success',
      });
      router.refresh();
    } catch (err: unknown) {
      pushToast({
        title: 'Override Failed',
        description: err instanceof ClientApiError ? err.message : 'Could not adjudicate ticket',
        variant: 'destructive',
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6" data-testid="admin-tickets-panel">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Escalated Academic Tickets &amp; Policy Overrides
        </h1>
        <p className="text-sm text-muted-foreground">
          Adjudicate <code>ESCALATED_ADMIN</code> and <code>LEAVE_EXCESS_OVERRIDE</code> requests
          beyond instructor authority, automatically updating student <code>effectiveDueDate</code>.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <TicketCheck className="h-5 w-5 text-primary" />
            Escalated Governance Queue ({tickets.length})
          </CardTitle>
          <CardDescription>
            Supporting medical/official documents are fetched via short-lived MinIO S3 pre-signed
            URLs.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {tickets.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              No escalated tickets awaiting Admin override.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Ticket Code</TableHead>
                  <TableHead>Section &amp; Student</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Requested Due Date</TableHead>
                  <TableHead>Evidence</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tickets.map((t) => (
                  <TableRow key={t.id} data-testid={`admin-ticket-row-${t.ticketCode}`}>
                    <TableCell className="font-mono text-xs font-semibold">
                      {t.ticketCode}
                    </TableCell>
                    <TableCell className="text-xs">
                      <p className="font-semibold">{t.sectionCode ?? 'Section'}</p>
                      <p className="text-muted-foreground">{t.studentEmail ?? t.studentId}</p>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline">{t.type}</Badge>
                    </TableCell>
                    <TableCell className="text-xs">
                      {formatDateTime(t.requestedDueDate)}
                    </TableCell>
                    <TableCell>
                      {t.evidenceMinioKey ? (
                        <Button
                          type="button"
                          variant="link"
                          size="sm"
                          onClick={() => void handleOpenEvidence(t.evidenceMinioKey!)}
                          data-testid={`ticket-evidence-btn-${t.ticketCode}`}
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          View S3 Evidence
                        </Button>
                      ) : (
                        <span className="text-xs text-muted-foreground">None</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          t.status === TicketStatus.APPROVED
                            ? 'success'
                            : t.status === TicketStatus.ESCALATED_ADMIN
                              ? 'warning'
                              : 'secondary'
                        }
                      >
                        {t.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      {t.status === TicketStatus.ESCALATED_ADMIN ||
                      t.status === TicketStatus.PENDING_TEACHER ? (
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => openAdjudicateModal(t)}
                          data-testid={`adjudicate-ticket-${t.ticketCode}-btn`}
                        >
                          <Gavel className="h-3.5 w-3.5" />
                          Adjudicate
                        </Button>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs text-emerald-700">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Resolved
                        </span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog open={reviewing !== null} onOpenChange={(o) => !o && setReviewing(null)}>
        <DialogContent data-testid="admin-ticket-override-dialog">
          <DialogHeader>
            <DialogTitle>Adjudicate Ticket {reviewing?.ticketCode}</DialogTitle>
            <DialogDescription>{reviewing?.reasonMarkdown}</DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label>Override Decision</Label>
              <select
                value={decision}
                onChange={(e) => setDecision(e.target.value as 'APPROVED' | 'REJECTED')}
                data-testid="override-decision-select"
                className="flex h-9 w-full rounded-md border border-input bg-card px-3 text-sm"
              >
                <option value="APPROVED">APPROVED (Apply Effective Due Date / Score)</option>
                <option value="REJECTED">REJECTED</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <Label>Approved Effective Due Date (ISO UTC)</Label>
              <Input
                value={dueDateInput}
                onChange={(e) => setDueDateInput(e.target.value)}
                placeholder="2026-12-25T23:59:59.000Z"
                data-testid="override-duedate-input"
              />
            </div>

            <div className="space-y-1.5">
              <Label>Administrative Resolution Note</Label>
              <Textarea
                rows={3}
                value={resolutionNote}
                onChange={(e) => setResolutionNote(e.target.value)}
                data-testid="override-note-textarea"
              />
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              disabled={submitting}
              onClick={() => void handleOverrideSubmit()}
              data-testid="confirm-ticket-override-btn"
            >
              {submitting ? 'Committing Override...' : 'Confirm Admin Override'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
