import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  /** Optional. Without it, limits and nightly work run inside this one process, so run only one API server. */
  REDIS_URL: z.string().optional().transform((v) => v || undefined),
  APP_SECRET: z.string().min(32, 'must be at least 32 characters'),
  SETUP_TOKEN: z.string().min(12, 'must be at least 12 characters'),
  /** `db` keeps uploads in PostgreSQL, for hosts whose disk is wiped on restart. */
  FILES_STORE: z.enum(['disk', 'db']).default('disk'),
  FILES_DIR: z.string().default('./data/files'),
  PORT: z.coerce.number().default(4000),
  COOKIE_SECURE: z.enum(['true', 'false']).default('true'),
  TRUST_PROXY: z.coerce.number().default(1),
});
const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Configuration problem:\n' + parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n'));
  process.exit(1);
}
export const env = parsed.data;
