import { Global, Injectable, Module, type OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { Redis } from 'ioredis';
import { Prisma, PrismaClient } from './generated/client.js';
import { env } from './env.js';

export { Prisma };
export const sql = Prisma.sql;
export type Tx = Prisma.TransactionClient;

@Injectable()
export class Db extends PrismaClient implements OnModuleDestroy {
  constructor() {
    // Prisma's driver writes timestamps without an offset, so the session must be UTC whatever the server's own zone is.
    super({
      adapter: new PrismaPg({ connectionString: env.DATABASE_URL, max: 20, options: '-c timezone=UTC' }),
      transactionOptions: { maxWait: 15000, timeout: 120000 },
    });
  }
  onModuleDestroy() {
    return this.$disconnect();
  }
}

@Injectable()
export class Cache implements OnModuleDestroy {
  private readonly redis = env.REDIS_URL ? new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1, enableOfflineQueue: false }) : null;
  private readonly local = new Map<string, { n: number; until: number }>();
  constructor() {
    this.redis?.on('error', (e) => console.error('redis:', e.message));
  }
  /** Counts a hit and reports whether it is over the limit. If Redis is down, account lockout still applies. */
  async overLimit(key: string, limit: number, seconds: number) {
    if (!this.redis) {
      const now = Date.now();
      if (this.local.size > 10000) for (const [k, v] of this.local) if (v.until < now) this.local.delete(k);
      let hit = this.local.get(key);
      if (!hit || hit.until < now) this.local.set(key, (hit = { n: 0, until: now + seconds * 1000 }));
      return ++hit.n > limit;
    }
    try {
      const n = await this.redis.incr(key);
      if (n === 1) await this.redis.expire(key, seconds);
      return n > limit;
    } catch {
      return false;
    }
  }
  onModuleDestroy() {
    this.redis?.disconnect();
  }
}

@Global()
@Module({ providers: [Db, Cache], exports: [Db, Cache] })
export class DbModule {}
