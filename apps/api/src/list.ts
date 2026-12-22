import type { Response } from 'express';
import ExcelJS from 'exceljs';
import { Readable } from 'node:stream';
import { audit, bad, type Ctx } from './core.js';
import { type Db, Prisma, sql } from './db.js';

export type ColType = 'text' | 'code' | 'int' | 'money' | 'percent' | 'date' | 'datetime' | 'status' | 'bool' | 'json';
/** key, heading, type, and whether it is hidden until the user turns it on. */
export type Col = [key: string, label: string, type?: ColType, hidden?: 'hidden'];
export type ListDef = {
  name: string;
  /** Module whose `.export` permission guards downloads. */
  module: string;
  /** Must select a unique `id`, used to keep paging stable. */
  from: Prisma.Sql;
  columns: Col[];
  search: string[];
  /** Extra columns that can be filtered on but are not shown. */
  filters?: string[];
  sort: string;
  /** Column that `from` and `to` filter on. */
  dateCol?: string;
  tz?: string;
};
export type Query = Record<string, string | undefined>;

const EXPORT_LIMIT = 100_000;
const q = (name: string) => Prisma.raw(`t."${name}"`);

/** One implementation of search, filter, sort, paging and export for every table in the product. */
export async function list(db: Db, ctx: Ctx, def: ListDef, query: Query, res: Response) {
  const cols = new Map(def.columns.map((c) => [c[0], c]));
  const where: Prisma.Sql[] = [sql`true`];
  const term = query.q?.trim();
  if (term) {
    const like = `%${term.replace(/[\\%_]/g, '\\$&')}%`;
    where.push(sql`(${Prisma.join(def.search.map((s) => sql`${q(s)}::text ILIKE ${like}`), ' OR ')})`);
  }
  for (const [k, v] of Object.entries(query)) {
    if (!k.startsWith('f.') || !v) continue;
    const key = k.slice(2);
    if (!cols.has(key) && !def.filters?.includes(key)) throw bad(`Unknown filter: ${key}`);
    where.push(sql`${q(key)}::text = ANY(${v.split(',')}::text[])`);
  }
  if (def.dateCol)
    for (const [k, op] of [['from', '>='], ['to', '<=']] as const) {
      const v = query[k];
      if (!v) continue;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw bad('Dates must look like 2026-04-01');
      where.push(sql`(${q(def.dateCol)} AT TIME ZONE ${def.tz ?? 'Asia/Kolkata'})::date ${Prisma.raw(op)} ${v}::date`);
    }
  const sort = query.sort || def.sort;
  const sortKey = sort.replace(/^-/, '');
  if (!cols.has(sortKey)) throw bad(`Cannot sort by ${sortKey}`);
  const order = sql`${q(sortKey)} ${Prisma.raw(sort.startsWith('-') ? 'DESC NULLS LAST' : 'ASC NULLS LAST')}`;
  const base = sql`FROM (${def.from}) t WHERE ${Prisma.join(where, ' AND ')}`;

  if (query.format) {
    ctx.need(`${def.module}.export`);
    const rows = await db.$queryRaw<any[]>`SELECT t.* ${base} ORDER BY ${order}, t.id LIMIT ${EXPORT_LIMIT + 1}`;
    if (rows.length > EXPORT_LIMIT) throw bad(`That is more than ${EXPORT_LIMIT.toLocaleString('en-IN')} rows. Narrow the filters and try again.`);
    const want = query.cols?.split(',');
    const shown = def.columns.filter((c) => (want ? want.includes(c[0]) : c[3] !== 'hidden'));
    await audit(db, ctx, 'EXPORT', def.name, null, `${rows.length} rows as ${query.format}`);
    return sendFile(res, def.name, query.format, shown, rows, def.tz);
  }

  const size = Math.min(Math.max(Number(query.page_size) || 50, 1), 500);
  const page = Math.max(Number(query.page) || 1, 1);
  const [rows, [{ n }]] = await Promise.all([
    db.$queryRaw<any[]>`SELECT t.* ${base} ORDER BY ${order}, t.id LIMIT ${size} OFFSET ${(page - 1) * size}`,
    db.$queryRaw<{ n: number }[]>`SELECT count(*)::int n ${base}`,
  ]);
  res.json({ rows: plain(rows), total: n, page, page_size: size, columns: def.columns.map(([key, label, type = 'text', hidden]) => ({ key, label, type, hidden: !!hidden })), has_dates: !!def.dateCol });
}

export const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? Number(x) : x)));

const stamp = (d: Date, tz = 'Asia/Kolkata') => d.toLocaleString('sv-SE', { timeZone: tz }).slice(0, 16);
function cell(v: any, type: ColType = 'text', tz?: string) {
  if (v == null) return null;
  if (type === 'money') return Number(v) / 100;
  if (type === 'percent') return Number(v) / 100;
  if (type === 'int') return Number(v);
  if (type === 'bool') return v ? 'Yes' : 'No';
  if (v instanceof Date) return type === 'date' ? v.toISOString().slice(0, 10) : stamp(v, tz);
  if (typeof v === 'object') return JSON.stringify(v);
  // Spreadsheets run text that starts like a formula, so it is escaped.
  return /^[=+\-@\t\r]/.test(String(v)) ? `'${v}` : String(v);
}

export async function sendFile(res: Response, name: string, format: string, cols: Col[], rows: any[], tz?: string) {
  if (format !== 'csv' && format !== 'xlsx') throw bad('Format must be csv or xlsx');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(name.slice(0, 31), { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = cols.map((c) => ({ header: c[1], width: Math.max(12, c[1].length + 3), style: c[2] === 'money' ? { numFmt: '#,##0.00' } : {} }));
  ws.getRow(1).font = { bold: true };
  for (const r of rows) ws.addRow(cols.map((c) => cell(r[c[0]], c[2], tz)));
  const file = `${name}-${stamp(new Date()).slice(0, 10)}.${format}`;
  res.setHeader('Content-Disposition', `attachment; filename="${file}"`);
  if (format === 'csv') {
    res.type('text/csv; charset=utf-8');
    res.send('\ufeff' + Buffer.from(await wb.csv.writeBuffer()).toString('utf8'));
  } else {
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
    res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(Buffer.from(await wb.xlsx.writeBuffer()));
  }
}

/** Reads the first sheet of a CSV or XLSX file into rows keyed by lower_snake_case headings. */
export async function readSheet(file: { buffer: Buffer; originalname: string } | undefined, maxRows = 5000) {
  if (!file) throw bad('Choose a file to import');
  const wb = new ExcelJS.Workbook();
  try {
    if (/\.csv$/i.test(file.originalname)) await wb.csv.read(Readable.from([file.buffer.toString('utf8').replace(/^\ufeff/, '')]), { map: (v: any) => v });
    else if (/\.xlsx$/i.test(file.originalname)) await wb.xlsx.load(file.buffer as any);
    else throw 0;
  } catch {
    throw bad('Use a .csv or .xlsx file');
  }
  const ws = wb.worksheets[0];
  if (!ws || ws.rowCount < 2) throw bad('The file has no data rows');
  if (ws.rowCount - 1 > maxRows) throw bad(`Import at most ${maxRows.toLocaleString('en-IN')} rows at a time`);
  const text = (v: any): string => {
    if (v == null) return '';
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    if (typeof v === 'object') return text(v.result ?? v.text ?? v.richText?.map((x: any) => x.text).join(''));
    return String(v).trim();
  };
  const heads: string[] = [];
  ws.getRow(1).eachCell({ includeEmpty: true }, (c, i) => (heads[i] = text(c.value).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')));
  const rows: { line: number; data: Record<string, string> }[] = [];
  ws.eachRow((r, line) => {
    if (line === 1) return;
    const data: Record<string, string> = {};
    heads.forEach((h, i) => h && (data[h] = text(r.getCell(i).value)));
    if (Object.values(data).some(Boolean)) rows.push({ line, data });
  });
  if (!rows.length) throw bad('The file has no data rows');
  return { heads: heads.filter(Boolean), rows };
}
