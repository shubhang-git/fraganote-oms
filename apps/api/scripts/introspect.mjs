// Writes prisma/schema.prisma from the migrated database, so SQL migrations stay the only source of truth.
import pg from 'pg'; import { writeFileSync, mkdirSync } from 'node:fs';
const c = new pg.Client(process.env.DATABASE_URL); await c.connect();
const cols = (await c.query(`SELECT table_name t, column_name n, data_type d, udt_name u, is_nullable='YES' nul, column_default def
  FROM information_schema.columns WHERE table_schema='public' AND table_name<>'schema_migrations' ORDER BY table_name, ordinal_position`)).rows;
const keys = (await c.query(`SELECT i.indrelid::regclass::text t, i.indisprimary p, array_agg(a.attname::text ORDER BY k.o) cols
  FROM pg_index i CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(n,o) JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.n
  JOIN pg_class cl ON cl.oid=i.indrelid JOIN pg_namespace ns ON ns.oid=cl.relnamespace
  WHERE ns.nspname='public' AND i.indisunique AND i.indpred IS NULL AND i.indexprs IS NULL GROUP BY i.indexrelid,i.indrelid,i.indisprimary`)).rows;
const T = { uuid: ['String', '@db.Uuid'], text: ['String'], int4: ['Int'], int8: ['BigInt'], bool: ['Boolean'], jsonb: ['Json'], timestamptz: ['DateTime', '@db.Timestamptz(3)'], bytea: ['Bytes'], date: ['DateTime', '@db.Date'] };
let out = `// Generated from migrations/*.sql by scripts/introspect.mjs. Do not edit.
generator client {
  provider = "prisma-client"
  output   = "../src/generated"
}

datasource db {
  provider = "postgresql"
}
`;
for (const t of [...new Set(cols.map((x) => x.t))]) {
  const k = keys.filter((x) => x.t === t), pk = k.find((x) => x.p).cols;
  out += `\nmodel ${t} {\n`;
  for (const f of cols.filter((x) => x.t === t)) {
    const arr = f.u.startsWith('_'), [ty, db] = T[arr ? f.u.slice(1) : f.u];
    let def = '';
    if (f.def) {
      const lit = f.def.match(/^'([^{}]*)'::text$/);
      if (f.def.startsWith('nextval') && f.n === 'id') def = '@default(autoincrement())';
      else if (f.def === 'now()') def = '@default(now())';
      else if (/^(true|false|\d+)$/.test(f.def)) def = `@default(${f.def})`;
      else if (lit) def = `@default("${lit[1]}")`;
      else def = `@default(dbgenerated(${JSON.stringify(f.def)}))`;
    }
    out += `  ${f.n} ${ty}${arr ? '[]' : f.nul ? '?' : ''} ${pk.length === 1 && pk[0] === f.n ? '@id ' : ''}${def}${f.n === 'updated_at' ? ' @updatedAt' : ''} ${db ?? ''}\n`;
  }
  if (pk.length > 1) out += `  @@id([${pk}])\n`;
  for (const u of k.filter((x) => !x.p)) out += `  @@unique([${u.cols}])\n`;
  out += '}\n';
}
mkdirSync('prisma', { recursive: true }); writeFileSync('prisma/schema.prisma', out); await c.end();
