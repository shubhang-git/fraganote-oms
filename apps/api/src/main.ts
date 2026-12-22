import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { AuthController } from './auth.js';
import { AccessGuard, ErrorFilter } from './core.js';
import { DbModule } from './db.js';
import { DocumentController } from './documents.js';
import { env } from './env.js';
import { FileController, Storage } from './files.js';
import { InventoryController } from './inventory.js';
import { OrgController } from './org.js';
import { Jobs, OversightController } from './oversight.js';
import { PeopleController } from './people.js';
import { ProductController } from './products.js';
import { StockEngine } from './stock.js';
import { WarehouseController } from './warehouses.js';

@Module({
  imports: [DbModule],
  controllers: [AuthController, OrgController, WarehouseController, PeopleController, ProductController, FileController, InventoryController, DocumentController, OversightController],
  providers: [StockEngine, Storage, Jobs, { provide: APP_GUARD, useClass: AccessGuard }, { provide: APP_FILTER, useClass: ErrorFilter }],
})
class AppModule {}

const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn'] });
app.setGlobalPrefix('api/v1');
app.set('trust proxy', env.TRUST_PROXY);
app.use(helmet());
app.use(cookieParser());
app.useBodyParser('json', { limit: '2mb' });
app.enableShutdownHooks();
await app.listen(env.PORT);
console.log(`API ready on port ${env.PORT}`);
