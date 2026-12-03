// scripts/export-backlog-xlsx.mjs
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';

const HUY = 'Nguyễn Đức Huy';
const HAU = 'Mai Trung Hậu';

const ASSIGNEE_MAP = {
  'US-001': HUY, 'US-002': HAU, 'US-003': HUY, 'US-004': HAU,
  'US-005': HAU, 'US-006': HAU, 'US-007': HUY, 'US-008': HAU, 'US-009': HUY,
  'US-010': HUY, 'US-011': HUY, 'US-012': HUY, 'US-013': HAU,
  'US-014': HAU, 'US-015': HAU, 'US-016': HUY, 'US-017': HAU,
  'US-018': HAU, 'US-019': HUY, 'US-020': HAU, 'US-021': HUY,
  'US-022': HAU, 'US-023': HUY, 'US-024': HAU, 'US-025': HUY,
  'US-026': HAU, 'US-027': HUY, 'US-028': HAU, 'US-029': HUY, 'US-030': HUY,
  'US-031': HUY, 'US-032': HAU, 'US-033': HUY, 'US-034': HAU,
};

const mdPath = fs.existsSync('docs/BACKLOG.md') ? 'docs/BACKLOG.md' : 'BACKLOG.md';
const raw = fs.readFileSync(mdPath, 'utf8');

const stories = [];
let currentEpic = '';
const lines = raw.split(/\r?\n/);

for (let i = 0; i < lines.length; i++) {
  const epicMatch = lines[i].match(/^#\s+(EPIC\s+\d+)\s+—\s+(.+)$/);
  if (epicMatch) {
    currentEpic = `${epicMatch[1]}: ${epicMatch[2].trim()}`;
    continue;
  }
  const usMatch = lines[i].match(/^###\s+`(US-\d+)`\s+—\s+(.+)$/);
  if (usMatch) {
    const id = usMatch[1];
    const title = usMatch[2].trim();
    let block = '';
    for (let j = i + 1; j < lines.length && !lines[j].startsWith('### `US-') && !lines[j].startsWith('# EPIC '); j++) {
      block += lines[j] + '\n';
    }
    const meta = block.match(/\*\*Sprint:\*\*\s*(Sprint\s+\d+)\s*\|\s*\*\*Actor:\*\*\s*([^|]+)\|\s*\*\*Story Points:\*\*\s*`(\d+)`/);
    const storyText = (block.match(/- \*\*User Story:\*\*\s*(.+)/) || [])[1] || '';
    const models = (block.match(/- \*\*Impacted Prisma Models:\*\*\s*(.+)/) || [])[1] || '';
    const endpoints = [...block.matchAll(/^\s{2}-\s+`?([^`\n]+)`?/gm)].map((m) => m[1].trim()).join('\n');
    const ac = [...block.matchAll(/^\s{2}-\s+\*\*Given\*\*(.+)$/gm)].map((m) => '• Given' + m[1].trim()).join('\n');
    const tests = [...block.matchAll(/^\s{2}-\s+\*\*(Jest|Supertest|Playwright)[^*]*\*\*\s*(.+)$/gm)]
      .map((m) => `[${m[1]}] ${m[2].trim()}`).join('\n');

    const assignee = ASSIGNEE_MAP[id] || HUY;
    const reviewer = assignee === HUY ? HAU : HUY;

    stories.push({
      id,
      sprint: meta ? meta[1].trim() : '',
      epic: currentEpic.split(':')[0],
      epicFull: currentEpic,
      title,
      actor: meta ? meta[2].replace(/`/g, '').trim() : '',
      sp: meta ? Number(meta[3]) : 0,
      assignee,
      reviewer,
      status: 'To Do',
      userStory: storyText.replace(/`/g, ''),
      endpoints,
      models: models.replace(/`/g, ''),
      ac: ac.replace(/`/g, ''),
      tests: tests.replace(/`/g, ''),
    });
  }
}

const wb = new ExcelJS.Workbook();
wb.creator = 'Nguyễn Đức Huy & Mai Trung Hậu';
wb.created = new Date();

const headerFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
const headerFont = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };

// ================= SHEET 1: PRODUCT BACKLOG =================
const wsBacklog = wb.addWorksheet('01_Product_Backlog', { views: [{ state: 'frozen', xSplit: 4, ySplit: 1 }] });
wsBacklog.columns = [
  { header: 'Mã US', key: 'id', width: 11 },
  { header: 'Sprint', key: 'sprint', width: 12 },
  { header: 'Epic', key: 'epic', width: 11 },
  { header: 'Tên User Story', key: 'title', width: 42 },
  { header: 'Actor', key: 'actor', width: 20 },
  { header: 'Story Points', key: 'sp', width: 14 },
  { header: 'Assignee (Thực hiện)', key: 'assignee', width: 22 },
  { header: 'Reviewer (Duyệt PR)', key: 'reviewer', width: 22 },
  { header: 'Trạng thái', key: 'status', width: 15 },
  { header: 'Mô tả User Story', key: 'userStory', width: 48 },
  { header: 'OpenAPI Endpoints', key: 'endpoints', width: 38 },
  { header: 'Prisma Models', key: 'models', width: 32 },
  { header: 'Acceptance Criteria (Given/When/Then)', key: 'ac', width: 58 },
  { header: 'Test Cases (Jest / Supertest / Playwright)', key: 'tests', width: 52 },
];

wsBacklog.getRow(1).eachCell((cell) => {
  cell.fill = headerFill;
  cell.font = headerFont;
  cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
});
wsBacklog.getRow(1).height = 28;

stories.forEach((s, idx) => {
  const row = wsBacklog.addRow(s);
  const rowNum = idx + 2;
  row.alignment = { vertical: 'top', wrapText: true };
  row.getCell('id').alignment = { vertical: 'top', horizontal: 'center' };
  row.getCell('sprint').alignment = { vertical: 'top', horizontal: 'center' };
  row.getCell('epic').alignment = { vertical: 'top', horizontal: 'center' };
  row.getCell('sp').alignment = { vertical: 'top', horizontal: 'center' };
  row.getCell('status').alignment = { vertical: 'top', horizontal: 'center' };

  const isHuy = s.assignee === HUY;
  row.getCell('assignee').fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: isHuy ? 'FFDBEAFE' : 'FFDCFCE7' },
  };
  row.getCell('assignee').font = { bold: true, color: { argb: isHuy ? 'FF1E3A8A' : 'FF14532D' } };

  row.getCell('status').dataValidation = {
    type: 'list',
    allowBlank: false,
    formulae: ['"To Do,In Progress,In Review,Done"'],
  };
});
wsBacklog.autoFilter = 'A1:N35';

// ================= SHEET 2: WORKLOAD & SPRINT DASHBOARD =================
const wsDash = wb.addWorksheet('02_Workload_Summary', { views: [{ state: 'frozen', ySplit: 1 }] });
wsDash.columns = [
  { header: 'Sprint', width: 16 },
  { header: 'Tổng US', width: 14 },
  { header: 'Tổng Story Points', width: 18 },
  { header: `US (${HUY})`, width: 22 },
  { header: `SP (${HUY})`, width: 22 },
  { header: `US (${HAU})`, width: 22 },
  { header: `SP (${HAU})`, width: 22 },
];
wsDash.getRow(1).eachCell((cell) => {
  cell.fill = headerFill;
  cell.font = headerFont;
  cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
});
wsDash.getRow(1).height = 26;

for (let spIdx = 1; spIdx <= 6; spIdx++) {
  const sprintLabel = `Sprint ${spIdx}`;
  const r = spIdx + 1;
  wsDash.addRow([
    sprintLabel,
    { formula: `COUNTIF('01_Product_Backlog'!B2:B35, "${sprintLabel}")` },
    { formula: `SUMIF('01_Product_Backlog'!B2:B35, "${sprintLabel}", '01_Product_Backlog'!F2:F35)` },
    { formula: `COUNTIFS('01_Product_Backlog'!B2:B35, "${sprintLabel}", '01_Product_Backlog'!G2:G35, "${HUY}")` },
    { formula: `SUMIFS('01_Product_Backlog'!F2:F35, '01_Product_Backlog'!B2:B35, "${sprintLabel}", '01_Product_Backlog'!G2:G35, "${HUY}")` },
    { formula: `COUNTIFS('01_Product_Backlog'!B2:B35, "${sprintLabel}", '01_Product_Backlog'!G2:G35, "${HAU}")` },
    { formula: `SUMIFS('01_Product_Backlog'!F2:F35, '01_Product_Backlog'!B2:B35, "${sprintLabel}", '01_Product_Backlog'!G2:G35, "${HAU}")` },
  ]);
  wsDash.getRow(r).alignment = { horizontal: 'center', vertical: 'middle' };
}

const totalRow = wsDash.addRow([
  'TỔNG CỘNG',
  { formula: 'SUM(B2:B7)' },
  { formula: 'SUM(C2:C7)' },
  { formula: 'SUM(D2:D7)' },
  { formula: 'SUM(E2:E7)' },
  { formula: 'SUM(F2:F7)' },
  { formula: 'SUM(G2:G7)' },
]);
totalRow.font = { bold: true };
totalRow.alignment = { horizontal: 'center', vertical: 'middle' };

const outDir = fs.existsSync('docs') ? 'docs' : '.';
const outFile = path.join(outDir, 'Smart_LMS_Backlog.xlsx');
await wb.xlsx.writeFile(outFile);
console.log(`Exported ${stories.length} User Stories -> ${outFile}`);