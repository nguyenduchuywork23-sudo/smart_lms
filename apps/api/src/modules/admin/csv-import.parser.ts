import { Readable } from 'stream';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { parse } from 'csv-parse';
import { CsvCohortUserRow, CsvCohortUserRowSchema } from '@smart-lms/shared';
import { CsvRowErrorDto } from './dto/admin.dto';

export interface ParsedCsvCohortResult {
  totalRows: number;
  validRows: Array<{ rowNumber: number; data: CsvCohortUserRow }>;
  errors: CsvRowErrorDto[];
}

export async function parseAndValidateCohortCsv(
  rawCsvInput: Buffer | string,
): Promise<ParsedCsvCohortResult> {
  const text =
    typeof rawCsvInput === 'string'
      ? rawCsvInput.replace(/^\uFEFF/, '')
      : rawCsvInput.toString('utf8').replace(/^\uFEFF/, '');

  if (!text || text.trim().length === 0) {
    throw new BadRequestException({
      errorCode: 'EMPTY_CSV_PAYLOAD',
      message: 'CSV payload must contain header and at least one data row',
    });
  }

  const rawRecords: Array<Record<string, string>> = [];

  await new Promise<void>((resolve, reject) => {
    const parser = parse({
      bom: true,
      columns: (headers: string[]) => headers.map((h) => h.trim()),
      trim: true,
      skip_empty_lines: true,
      relax_column_count: true,
    });

    parser.on('readable', () => {
      let record: Record<string, string> | null = parser.read() as Record<string, string> | null;
      while (record !== null) {
        rawRecords.push(record);
        record = parser.read() as Record<string, string> | null;
      }
    });

    parser.on('error', (err: Error) => {
      reject(
        new BadRequestException({
          errorCode: 'MALFORMED_CSV_SYNTAX',
          message: `CSV syntax error: ${err.message}`,
        }),
      );
    });

    parser.on('end', () => resolve());

    Readable.from([Buffer.from(text, 'utf8')]).pipe(parser);
  });

  const validRows: Array<{ rowNumber: number; data: CsvCohortUserRow }> = [];
  const errors: CsvRowErrorDto[] = [];
  const seenEmails = new Set<string>();
  const seenInstitutionalCodes = new Set<string>();

  for (let idx = 0; idx < rawRecords.length; idx++) {
    const rowNumber = idx + 2; // Row 1 is CSV header
    const raw = rawRecords[idx] ?? {};

    const rawRole = (raw.role ?? '').trim().toUpperCase();

    // HARD SECURITY GATE (US-015): Block SYSADMIN / ADMIN role creation via CSV!
    if (rawRole === 'SYSADMIN' || rawRole === 'ADMIN') {
      throw new ForbiddenException({
        errorCode: 'PRIVILEGE_ESCALATION_BLOCKED',
        message: `PRIVILEGE_ESCALATION_BLOCKED: Row ${rowNumber} attempted to import forbidden privileged role '${rawRole}'`,
        details: [
          {
            row: rowNumber,
            field: 'role',
            reason: `Privileged role '${rawRole}' cannot be provisioned via CSV import`,
          },
        ],
      });
    }

    const candidate = {
      email: (raw.email ?? '').trim().toLowerCase(),
      fullName: (raw.fullName ?? raw.full_name ?? '').trim(),
      institutionalCode: (raw.institutionalCode ?? raw.institutional_code ?? '').trim(),
      role: rawRole,
      sectionCode: (raw.sectionCode ?? raw.section_code ?? '').trim(),
      giteaUsername: (raw.giteaUsername ?? raw.gitea_username ?? '').trim(),
    };

    const parsed = CsvCohortUserRowSchema.safeParse(candidate);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        errors.push({
          row: rowNumber,
          field: String(issue.path[0] ?? 'row'),
          reason: issue.message,
        });
      }
      continue;
    }

    const emailKey = parsed.data.email.toLowerCase();
    const codeKey = parsed.data.institutionalCode.toUpperCase();

    let hasDuplicate = false;
    if (seenEmails.has(emailKey)) {
      errors.push({
        row: rowNumber,
        field: 'email',
        reason: `Duplicate email '${parsed.data.email}' within CSV batch`,
      });
      hasDuplicate = true;
    }
    if (seenInstitutionalCodes.has(codeKey)) {
      errors.push({
        row: rowNumber,
        field: 'institutionalCode',
        reason: `Duplicate institutionalCode '${parsed.data.institutionalCode}' within CSV batch`,
      });
      hasDuplicate = true;
    }

    if (hasDuplicate) {
      continue;
    }

    seenEmails.add(emailKey);
    seenInstitutionalCodes.add(codeKey);
    validRows.push({
      rowNumber,
      data: parsed.data,
    });
  }

  return {
    totalRows: rawRecords.length,
    validRows,
    errors,
  };
}
