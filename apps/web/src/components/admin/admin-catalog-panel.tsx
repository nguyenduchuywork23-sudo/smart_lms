'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { CheckCircle2, GitBranch, Plus } from 'lucide-react';
import { SectionStatus, TermStatus } from '@smart-lms/shared';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest, ClientApiError } from '@/lib/api-client';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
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

const TermFormSchema = z.object({
  code: z.string().trim().min(2).max(32),
  name: z.string().trim().min(2).max(120),
  startDate: z.string().min(10),
  endDate: z.string().min(10),
  isCurrent: z.boolean().default(false),
});
type TermFormInput = z.infer<typeof TermFormSchema>;

const DeptFormSchema = z.object({
  code: z.string().trim().min(2).max(32),
  name: z.string().trim().min(2).max(150),
  description: z.string().max(500).optional(),
});
type DeptFormInput = z.infer<typeof DeptFormSchema>;

const CourseFormSchema = z.object({
  departmentId: z.string().uuid('Select a valid department'),
  code: z.string().trim().min(2).max(32),
  title: z.string().trim().min(2).max(200),
  credits: z.coerce.number().int().min(1).max(20),
  description: z.string().max(1000).optional(),
});
type CourseFormInput = z.infer<typeof CourseFormSchema>;

const SectionFormSchema = z.object({
  courseId: z.string().uuid('Select a valid course'),
  termId: z.string().uuid('Select a valid term'),
  sectionCode: z.string().trim().min(2).max(50),
  capacity: z.coerce.number().int().min(1).max(2000),
});
type SectionFormInput = z.infer<typeof SectionFormSchema>;

interface AdminCatalogPanelProps {
  initialTerms: ApiSchemas['AcademicTermResponseDto'][];
  initialDepartments: ApiSchemas['DepartmentResponseDto'][];
  initialCourses: ApiSchemas['CourseResponseDto'][];
  initialSections: ApiSchemas['CourseSectionResponseDto'][];
}

export function AdminCatalogPanel({
  initialTerms,
  initialDepartments,
  initialCourses,
  initialSections,
}: AdminCatalogPanelProps): React.ReactElement {
  const router = useRouter();
  const { pushToast } = useToast();
  const [terms, setTerms] = React.useState(initialTerms);
  const [departments, setDepartments] = React.useState(initialDepartments);
  const [courses, setCourses] = React.useState(initialCourses);
  const [sections, setSections] = React.useState(initialSections);
  const [modalMode, setModalMode] = React.useState<
    'term' | 'dept' | 'course' | 'section' | null
  >(null);

  const termForm = useForm<TermFormInput>({
    resolver: zodResolver(TermFormSchema),
    defaultValues: {
      code: '',
      name: '',
      startDate: '2027-01-15',
      endDate: '2027-05-30',
      isCurrent: false,
    },
  });

  const deptForm = useForm<DeptFormInput>({
    resolver: zodResolver(DeptFormSchema),
    defaultValues: { code: '', name: '', description: '' },
  });

  const courseForm = useForm<CourseFormInput>({
    resolver: zodResolver(CourseFormSchema),
    defaultValues: {
      departmentId: initialDepartments[0]?.id ?? '',
      code: '',
      title: '',
      credits: 3,
      description: '',
    },
  });

  const sectionForm = useForm<SectionFormInput>({
    resolver: zodResolver(SectionFormSchema),
    defaultValues: {
      courseId: initialCourses[0]?.id ?? '',
      termId: initialTerms.find((t) => t.isCurrent)?.id ?? initialTerms[0]?.id ?? '',
      sectionCode: '',
      capacity: 60,
    },
  });

  const handleSetCurrentTerm = async (termId: string): Promise<void> => {
    try {
      await apiClientRequest(`/admin/terms/${termId}`, {
        method: 'PATCH',
        body: { isCurrent: true, status: TermStatus.ACTIVE },
      });
      const latest = await apiClientRequest<ApiSchemas['AcademicTermResponseDto'][]>(
        '/admin/terms',
      );
      setTerms(latest);
      pushToast({
        title: 'Current Academic Term Activated',
        description: 'Previous active terms cleared transactionally.',
        variant: 'success',
      });
      router.refresh();
    } catch (err: unknown) {
      pushToast({
        title: 'Update Failed',
        description: err instanceof ClientApiError ? err.message : 'Unable to activate term',
        variant: 'destructive',
      });
    }
  };

  const onSubmitTerm = async (values: TermFormInput): Promise<void> => {
    try {
      const created = await apiClientRequest<ApiSchemas['AcademicTermResponseDto']>(
        '/admin/terms',
        {
          method: 'POST',
          body: {
            code: values.code,
            name: values.name,
            startDate: new Date(`${values.startDate}T00:00:00.000Z`).toISOString(),
            endDate: new Date(`${values.endDate}T23:59:59.000Z`).toISOString(),
            isCurrent: values.isCurrent,
            status: values.isCurrent ? TermStatus.ACTIVE : TermStatus.UPCOMING,
          },
        },
      );
      const latest = values.isCurrent
        ? await apiClientRequest<ApiSchemas['AcademicTermResponseDto'][]>('/admin/terms')
        : [created, ...terms];
      setTerms(latest);
      setModalMode(null);
      termForm.reset();
      pushToast({ title: `Term ${created.code} Created`, variant: 'success' });
      router.refresh();
    } catch (err: unknown) {
      pushToast({
        title: 'Create Term Failed',
        description: err instanceof ClientApiError ? err.message : 'Unable to create term',
        variant: 'destructive',
      });
    }
  };

  const onSubmitDept = async (values: DeptFormInput): Promise<void> => {
    try {
      const created = await apiClientRequest<ApiSchemas['DepartmentResponseDto']>(
        '/admin/departments',
        { method: 'POST', body: values },
      );
      setDepartments((prev) => [...prev, created]);
      setModalMode(null);
      deptForm.reset();
      pushToast({ title: `Department ${created.code} Created`, variant: 'success' });
      router.refresh();
    } catch (err: unknown) {
      pushToast({
        title: 'Create Department Failed',
        description: err instanceof ClientApiError ? err.message : 'Unable to create department',
        variant: 'destructive',
      });
    }
  };

  const onSubmitCourse = async (values: CourseFormInput): Promise<void> => {
    try {
      const created = await apiClientRequest<ApiSchemas['CourseResponseDto']>(
        '/admin/courses',
        { method: 'POST', body: values },
      );
      setCourses((prev) => [...prev, created]);
      sectionForm.setValue('courseId', created.id);
      setModalMode(null);
      courseForm.reset({
        departmentId: departments[0]?.id ?? '',
        code: '',
        title: '',
        credits: 3,
        description: '',
      });
      pushToast({ title: `Course ${created.code} Added to Catalog`, variant: 'success' });
      router.refresh();
    } catch (err: unknown) {
      pushToast({
        title: 'Create Course Failed',
        description: err instanceof ClientApiError ? err.message : 'Unable to create course',
        variant: 'destructive',
      });
    }
  };

  const onSubmitSection = async (values: SectionFormInput): Promise<void> => {
    try {
      const created = await apiClientRequest<ApiSchemas['CourseSectionResponseDto']>(
        '/admin/sections',
        {
          method: 'POST',
          body: {
            ...values,
            status: SectionStatus.OPEN,
          },
        },
      );
      setSections((prev) => [created, ...prev]);
      setModalMode(null);
      sectionForm.reset({
        courseId: courses[0]?.id ?? '',
        termId: terms.find((t) => t.isCurrent)?.id ?? terms[0]?.id ?? '',
        sectionCode: '',
        capacity: 60,
      });
      pushToast({
        title: `Section ${created.sectionCode} Provisioned`,
        description: `Gitea Org Namespace: ${created.giteaOrgName ?? 'ready'}`,
        variant: 'success',
      });
      router.refresh();
    } catch (err: unknown) {
      pushToast({
        title: 'Provision Section Failed',
        description: err instanceof ClientApiError ? err.message : 'Unable to create section',
        variant: 'destructive',
      });
    }
  };

  return (
    <div className="space-y-6" data-testid="admin-catalog-panel">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Academic Catalog &amp; Section Provisioning
          </h1>
          <p className="text-sm text-muted-foreground">
            Manage AcademicTerms, Departments, Courses, and CourseSections with automated Gitea
            organization provisioning.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setModalMode('term')}
            data-testid="open-create-term-btn"
          >
            <Plus className="h-3.5 w-3.5" />
            New Term
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setModalMode('dept')}
            data-testid="open-create-dept-btn"
          >
            <Plus className="h-3.5 w-3.5" />
            New Department
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              courseForm.setValue('departmentId', departments[0]?.id ?? '');
              setModalMode('course');
            }}
            data-testid="open-create-course-btn"
          >
            <Plus className="h-3.5 w-3.5" />
            New Course
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              sectionForm.setValue('courseId', courses[0]?.id ?? '');
              sectionForm.setValue(
                'termId',
                terms.find((t) => t.isCurrent)?.id ?? terms[0]?.id ?? '',
              );
              setModalMode('section');
            }}
            data-testid="open-create-section-btn"
          >
            <Plus className="h-3.5 w-3.5" />
            New CourseSection
          </Button>
        </div>
      </div>

      <Tabs defaultValue="sections">
        <TabsList>
          <TabsTrigger value="sections" data-testid="catalog-tab-sections">
            Course Sections ({sections.length})
          </TabsTrigger>
          <TabsTrigger value="courses" data-testid="catalog-tab-courses">
            Catalog Courses ({courses.length})
          </TabsTrigger>
          <TabsTrigger value="departments" data-testid="catalog-tab-departments">
            Departments ({departments.length})
          </TabsTrigger>
          <TabsTrigger value="terms" data-testid="catalog-tab-terms">
            Academic Terms ({terms.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="sections">
          <Card>
            <CardHeader>
              <CardTitle>Provisioned Course Sections</CardTitle>
              <CardDescription>
                Each section maps 1:1 to a private Gitea organization namespace for coding
                repositories.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Section Code</TableHead>
                    <TableHead>Course</TableHead>
                    <TableHead>Term</TableHead>
                    <TableHead>Gitea Organization</TableHead>
                    <TableHead>Roster / Capacity</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sections.map((sec) => (
                    <TableRow key={sec.id} data-testid={`section-row-${sec.sectionCode}`}>
                      <TableCell className="font-semibold">{sec.sectionCode}</TableCell>
                      <TableCell>
                        {sec.courseCode} — {sec.courseTitle}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline">{sec.termCode}</Badge>
                      </TableCell>
                      <TableCell>
                        <Badge variant="secondary" className="gap-1 font-mono text-xs">
                          <GitBranch className="h-3 w-3" />
                          {sec.giteaOrgName ?? 'pending'}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs">
                        {sec.teacherCount} Teacher • {sec.studentCount}/{sec.capacity} Students
                      </TableCell>
                      <TableCell>
                        <Badge variant="success">{sec.status}</Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="courses">
          <Card>
            <CardHeader>
              <CardTitle>Institutional Course Catalog</CardTitle>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Code</TableHead>
                    <TableHead>Title</TableHead>
                    <TableHead>Department</TableHead>
                    <TableHead>Credits</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {courses.map((c) => (
                    <TableRow key={c.id} data-testid={`course-row-${c.code}`}>
                      <TableCell className="font-mono font-semibold">{c.code}</TableCell>
                      <TableCell>{c.title}</TableCell>
                      <TableCell>
                        <Badge variant="secondary">{c.departmentCode ?? 'DEPT'}</Badge>
                      </TableCell>
                      <TableCell>{c.credits}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="departments">
          <Card>
            <CardHeader>
              <CardTitle>Academic Departments</CardTitle>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Code</TableHead>
                    <TableHead>Department Name</TableHead>
                    <TableHead>Description</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {departments.map((d) => (
                    <TableRow key={d.id}>
                      <TableCell className="font-mono font-semibold">{d.code}</TableCell>
                      <TableCell>{d.name}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {d.description ?? '—'}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="terms">
          <Card>
            <CardHeader>
              <CardTitle>Academic Terms &amp; Grading Policies</CardTitle>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Term Code</TableHead>
                    <TableHead>Name</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Current Flag</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {terms.map((t) => (
                    <TableRow key={t.id}>
                      <TableCell className="font-mono font-semibold">{t.code}</TableCell>
                      <TableCell>{t.name}</TableCell>
                      <TableCell>
                        <Badge variant={t.isCurrent ? 'success' : 'secondary'}>{t.status}</Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        {t.isCurrent ? (
                          <Badge variant="success" className="gap-1">
                            <CheckCircle2 className="h-3 w-3" />
                            Current Term
                          </Badge>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => void handleSetCurrentTerm(t.id)}
                          >
                            Set Current
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Create Course Modal */}
      <Dialog open={modalMode === 'course'} onOpenChange={(o) => !o && setModalMode(null)}>
        <DialogContent data-testid="create-course-dialog">
          <DialogHeader>
            <DialogTitle>Create Catalog Course</DialogTitle>
            <DialogDescription>Add a credit-bearing course under a Department.</DialogDescription>
          </DialogHeader>
          <form onSubmit={courseForm.handleSubmit(onSubmitCourse)} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="course-dept">Department</Label>
              <select
                id="course-dept"
                className="flex h-9 w-full rounded-md border border-input bg-card px-3 text-sm"
                data-testid="course-dept-select"
                {...courseForm.register('departmentId')}
              >
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.code} — {d.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="course-code">Course Code</Label>
                <Input
                  id="course-code"
                  placeholder="CS402"
                  data-testid="course-code-input"
                  {...courseForm.register('code')}
                />
                {courseForm.formState.errors.code && (
                  <p className="text-xs text-red-600">
                    {courseForm.formState.errors.code.message}
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="course-credits">Credits</Label>
                <Input
                  id="course-credits"
                  type="number"
                  data-testid="course-credits-input"
                  {...courseForm.register('credits')}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="course-title">Course Title</Label>
              <Input
                id="course-title"
                placeholder="Cloud-Native Security Engineering"
                data-testid="course-title-input"
                {...courseForm.register('title')}
              />
              {courseForm.formState.errors.title && (
                <p className="text-xs text-red-600">
                  {courseForm.formState.errors.title.message}
                </p>
              )}
            </div>
            <DialogFooter>
              <Button type="submit" data-testid="submit-create-course-btn">
                Create Course
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Create Section Modal */}
      <Dialog open={modalMode === 'section'} onOpenChange={(o) => !o && setModalMode(null)}>
        <DialogContent data-testid="create-section-dialog">
          <DialogHeader>
            <DialogTitle>Provision CourseSection</DialogTitle>
            <DialogDescription>
              Creates section cohort and provisions its private Gitea organization namespace.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={sectionForm.handleSubmit(onSubmitSection)} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="sec-course">Course</Label>
              <select
                id="sec-course"
                className="flex h-9 w-full rounded-md border border-input bg-card px-3 text-sm"
                data-testid="section-course-select"
                {...sectionForm.register('courseId')}
              >
                {courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code} — {c.title}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sec-term">Academic Term</Label>
              <select
                id="sec-term"
                className="flex h-9 w-full rounded-md border border-input bg-card px-3 text-sm"
                data-testid="section-term-select"
                {...sectionForm.register('termId')}
              >
                {terms.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.code} — {t.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="sec-code">Section Code</Label>
                <Input
                  id="sec-code"
                  placeholder="CS402-01"
                  data-testid="section-code-input"
                  {...sectionForm.register('sectionCode')}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="sec-cap">Capacity</Label>
                <Input
                  id="sec-cap"
                  type="number"
                  data-testid="section-capacity-input"
                  {...sectionForm.register('capacity')}
                />
              </div>
            </div>
            <DialogFooter>
              <Button type="submit" data-testid="submit-create-section-btn">
                Provision Section
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Create Term Modal */}
      <Dialog open={modalMode === 'term'} onOpenChange={(o) => !o && setModalMode(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create Academic Term</DialogTitle>
          </DialogHeader>
          <form onSubmit={termForm.handleSubmit(onSubmitTerm)} className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Term Code</Label>
                <Input placeholder="2027-SPRING" {...termForm.register('code')} />
              </div>
              <div className="space-y-1.5">
                <Label>Name</Label>
                <Input placeholder="Spring 2027" {...termForm.register('name')} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Start Date</Label>
                <Input type="date" {...termForm.register('startDate')} />
              </div>
              <div className="space-y-1.5">
                <Label>End Date</Label>
                <Input type="date" {...termForm.register('endDate')} />
              </div>
            </div>
            <DialogFooter>
              <Button type="submit">Create Term</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Create Department Modal */}
      <Dialog open={modalMode === 'dept'} onOpenChange={(o) => !o && setModalMode(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create Academic Department</DialogTitle>
          </DialogHeader>
          <form onSubmit={deptForm.handleSubmit(onSubmitDept)} className="space-y-4">
            <div className="space-y-1.5">
              <Label>Department Code</Label>
              <Input placeholder="SE" {...deptForm.register('code')} />
            </div>
            <div className="space-y-1.5">
              <Label>Department Name</Label>
              <Input placeholder="Software Engineering" {...deptForm.register('name')} />
            </div>
            <DialogFooter>
              <Button type="submit">Create Department</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
