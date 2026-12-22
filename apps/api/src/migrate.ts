import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import pg from 'pg';

/** Applies migrations/*.sql in order, each in its own transaction. Refuses to run if an applied file was edited. */
const dir = new URL('../migrations/', import.meta.url);
const db = new pg.Client(process.env.DATABASE_URL);
await db.connect();
try {
  await db.query(`SELECT pg_advisory_lock(727001)`);
  await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, at timestamptz NOT NULL DEFAULT now())`);
  const done = new Map((await db.query(`SELECT name, checksum FROM schema_migrations`)).rows.map((r) => [r.name, r.checksum]));
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    const sql = readFileSync(new URL(name, dir), 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');
    if (done.has(name)) {
      if (done.get(name) !== checksum) throw new Error(`${name} was edited after it was applied. Add a new migration instead.`);
      continue;
    }
    await db.query('BEGIN');
    try {
      await db.query(sql);
      await db.query(`INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)`, [name, checksum]);
      await db.query('COMMIT');
    } catch (e) {
      await db.query('ROLLBACK');
      throw e;
    }
    console.log(`applied ${name}`);
  }
} finally {
  await db.end();
}
