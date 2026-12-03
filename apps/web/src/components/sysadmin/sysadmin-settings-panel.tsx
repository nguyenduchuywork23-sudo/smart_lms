'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Edit3, EyeOff, Lock, Settings2 } from 'lucide-react';
import { SettingCategory, type JsonValue } from '@smart-lms/shared';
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

const EditSettingFormSchema = z.object({
  rawJson: z.string().min(2, 'Valid JSON object is required'),
  description: z.string().max(500).optional(),
});
type EditSettingFormInput = z.infer<typeof EditSettingFormSchema>;

interface SysAdminSettingsPanelProps {
  initialSettings: ApiSchemas['SystemSettingItemDto'][];
}

const CATEGORIES: Array<'ALL' | SettingCategory> = [
  'ALL',
  SettingCategory.STORAGE,
  SettingCategory.GITEA,
  SettingCategory.OAUTH,
  SettingCategory.SMTP,
  SettingCategory.SECURITY,
  SettingCategory.MAINTENANCE,
  SettingCategory.ACADEMIC_DEFAULT,
];

export function SysAdminSettingsPanel({
  initialSettings,
}: SysAdminSettingsPanelProps): React.ReactElement {
  const router = useRouter();
  const { pushToast } = useToast();
  const [settings, setSettings] = React.useState(initialSettings);
  const [selectedCategory, setSelectedCategory] = React.useState<'ALL' | SettingCategory>('ALL');
  const [editing, setEditing] = React.useState<ApiSchemas['SystemSettingItemDto'] | null>(null);
  const [quickMaxMb, setQuickMaxMb] = React.useState<string>('');
  const [formError, setFormError] = React.useState<string | null>(null);

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<EditSettingFormInput>({
    resolver: zodResolver(EditSettingFormSchema),
    defaultValues: {
      rawJson: '{}',
      description: '',
    },
  });

  const openEditDialog = (item: ApiSchemas['SystemSettingItemDto']): void => {
    setEditing(item);
    setFormError(null);
    const valObj =
      item.valueJson !== null && typeof item.valueJson === 'object' && !Array.isArray(item.valueJson)
        ? (item.valueJson as Record<string, JsonValue>)
        : {};
    if (typeof valObj.maxMb === 'number') {
      setQuickMaxMb(String(valObj.maxMb));
    } else {
      setQuickMaxMb('');
    }
    reset({
      rawJson: JSON.stringify(item.valueJson, null, 2),
      description: item.description ?? '',
    });
  };

  const onSaveSetting = async (values: EditSettingFormInput): Promise<void> => {
    if (!editing) return;
    setFormError(null);

    let parsedJson: Record<string, JsonValue>;
    try {
      const candidate = JSON.parse(values.rawJson) as unknown;
      if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) {
        setFormError('Configuration valueJson must be a JSON object.');
        return;
      }
      parsedJson = candidate as Record<string, JsonValue>;
    } catch {
      setFormError('Invalid JSON syntax.');
      return;
    }

    try {
      const updated = await apiClientRequest<ApiSchemas['SystemSettingItemDto']>(
        `/sysadmin/settings/${encodeURIComponent(editing.key)}`,
        {
          method: 'PUT',
          body: {
            valueJson: parsedJson,
            description: values.description,
            category: editing.category,
            isSecret: editing.isSecret,
          },
        },
      );
      setSettings((prev) => prev.map((s) => (s.key === updated.key ? updated : s)));
      pushToast({
        title: 'Runtime Configuration Updated',
        description: `${updated.key} saved and recorded in immutable AuditLog.`,
        variant: 'success',
      });
      setEditing(null);
      router.refresh();
    } catch (err: unknown) {
      setFormError(err instanceof ClientApiError ? err.message : 'Failed to update setting.');
    }
  };

  const visibleSettings =
    selectedCategory === 'ALL'
      ? settings
      : settings.filter((s) => s.category === selectedCategory);

  return (
    <div className="space-y-6" data-testid="sysadmin-settings-panel">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Dynamic Runtime System Configuration
        </h1>
        <p className="text-sm text-muted-foreground">
          Modify runtime storage ceilings, Gitea integration, OAuth2, and SMTP parameters with
          AES-256-GCM secret masking and before/after AuditLog capture.
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        {CATEGORIES.map((cat) => (
          <Button
            key={cat}
            type="button"
            size="sm"
            variant={selectedCategory === cat ? 'default' : 'outline'}
            onClick={() => setSelectedCategory(cat)}
          >
            {cat}
          </Button>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Settings2 className="h-5 w-5 text-primary" />
            SystemSetting Registry ({visibleSettings.length})
          </CardTitle>
          <CardDescription>
            Secret values (<code>isSecret: true</code>) are masked as <code>********abcd</code> and
            never transmitted in cleartext.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Setting Key</TableHead>
                <TableHead>Category</TableHead>
                <TableHead>Value (Masked if Secret)</TableHead>
                <TableHead>Updated At</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleSettings.map((item) => (
                <TableRow key={item.key} data-testid={`setting-row-${item.key}`}>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <code className="font-mono text-xs font-semibold text-slate-900">
                        {item.key}
                      </code>
                      {item.isSecret && (
                        <Badge variant="warning" className="gap-1 text-[10px]">
                          <EyeOff className="h-3 w-3" />
                          Secret
                        </Badge>
                      )}
                    </div>
                    {item.description && (
                      <p className="mt-0.5 text-xs text-muted-foreground">{item.description}</p>
                    )}
                  </TableCell>
                  <TableCell>
                    <Badge variant="secondary">{item.category}</Badge>
                  </TableCell>
                  <TableCell>
                    <pre
                      data-testid={`setting-value-${item.key}`}
                      className="max-w-md overflow-x-auto rounded bg-slate-50 p-2 font-mono text-xs text-slate-800"
                    >
                      {JSON.stringify(item.valueJson)}
                    </pre>
                  </TableCell>
                  <TableCell className="text-xs">{formatDateTime(item.updatedAt)}</TableCell>
                  <TableCell className="text-right">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => openEditDialog(item)}
                      data-testid={`edit-setting-${item.key}-btn`}
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      Edit
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent className="max-w-lg" data-testid="edit-setting-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {editing?.isSecret && <Lock className="h-4 w-4 text-amber-600" />}
              Update {editing?.key}
            </DialogTitle>
            <DialogDescription>
              Changes apply immediately without restarting the API container and write an immutable
              AuditLog entry.
            </DialogDescription>
          </DialogHeader>

          {formError && (
            <div className="rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              {formError}
            </div>
          )}

          <form onSubmit={handleSubmit(onSaveSetting)} className="space-y-4">
            {editing?.key === 'storage.maxUploadSizeMb' && (
              <div className="space-y-1.5">
                <Label htmlFor="quick-max-mb">Max Upload Ceiling (MB)</Label>
                <Input
                  id="quick-max-mb"
                  type="number"
                  min={1}
                  max={10240}
                  value={quickMaxMb}
                  data-testid="quick-max-upload-mb-input"
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setQuickMaxMb(nextVal);
                    const num = Number(nextVal);
                    if (Number.isFinite(num) && num > 0) {
                      setValue('rawJson', JSON.stringify({ maxMb: num }, null, 2), {
                        shouldValidate: true,
                      });
                    }
                  }}
                />
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="setting-json">Configuration Payload (JSON Object)</Label>
              <Textarea
                id="setting-json"
                rows={5}
                data-testid="setting-json-textarea"
                className="font-mono text-xs"
                {...register('rawJson')}
              />
              {errors.rawJson && (
                <p className="text-xs text-red-600">{errors.rawJson.message}</p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="setting-desc">Description</Label>
              <Input id="setting-desc" {...register('description')} />
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditing(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={isSubmitting} data-testid="save-setting-submit-btn">
                {isSubmitting ? 'Saving...' : 'Save Configuration'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
