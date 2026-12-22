import { Controller, Delete, Get, Injectable, Param, Post, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { audit, bad, type Ctx, IdPipe, Me, missing, Perm, SignedIn } from './core.js';
import { sha256 } from './crypto.js';
import { Db } from './db.js';
import { env } from './env.js';

/** The only place that touches file storage. An S3 driver replaces these two methods. */
@Injectable()
export class Storage {
  private readonly root = resolve(env.FILES_DIR);
  constructor(private readonly db: Db) {}
  async put(key: string, data: Buffer) {
    if (env.FILES_STORE === 'db') return void (await this.db.$executeRaw`INSERT INTO file_blobs (storage_key, data) VALUES (${key}, decode(${data.toString('base64')}, 'base64'))`);
    const path = resolve(this.root, key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
  }
  async get(key: string) {
    if (env.FILES_STORE === 'db') {
      const [r] = await this.db.$queryRaw<{ d: string }[]>`SELECT encode(data, 'base64') d FROM file_blobs WHERE storage_key = ${key}`;
      if (!r) throw missing('File');
      return Buffer.from(r.d, 'base64');
    }
    return readFile(resolve(this.root, key));
  }
}

type Upload = { buffer: Buffer; originalname: string; size: number };
/** Trusts the bytes, not the file name. SVG is refused because it can carry scripts. */
function imageType(b: Buffer) {
  if (b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  throw bad('Use a PNG, JPEG or WebP image');
}
export const upload = (mb: number) => FileInterceptor('file', { limits: { fileSize: mb * 1024 * 1024, files: 1 } });

@Controller()
export class FileController {
  constructor(private readonly db: Db, private readonly storage: Storage) {}

  private async save(me: Ctx, file: Upload | undefined, owner_type: string, owner_id: string) {
    if (!file) throw bad('Choose an image');
    const mime = imageType(file.buffer), key = `${me.companyId}/${randomUUID()}`;
    await this.storage.put(key, file.buffer);
    return this.db.files.create({ data: { company_id: me.companyId, storage_key: key, name: file.originalname.slice(0, 200), mime, size: file.size, sha256: sha256(file.buffer), owner_type, owner_id, created_by: me.user.id } });
  }

  @Perm('product.view') @Get('skus/:id/images')
  images(@Me() me: Ctx, @Param('id', IdPipe) id: string) {
    return this.db.files.findMany({ where: { owner_type: 'sku', owner_id: id, company_id: me.companyId, deleted_at: null }, select: { id: true, name: true }, orderBy: { created_at: 'asc' } });
  }
  @Perm('product.edit') @Post('skus/:id/images') @UseInterceptors(upload(5))
  async addImage(@Me() me: Ctx, @Param('id', IdPipe) id: string, @UploadedFile() file: Upload) {
    const s = await this.db.skus.findFirst({ where: { id, company_id: me.companyId } });
    if (!s) throw missing('SKU');
    const r = await this.save(me, file, 'sku', id);
    await audit(this.db, me, 'IMAGE_ADDED', 'sku', id, s.code, null, { image: r.name });
    return { id: r.id, name: r.name };
  }
  @Perm('product.edit') @Delete('skus/:id/images/:fid')
  async dropImage(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Param('fid', IdPipe) fid: string) {
    const { count } = await this.db.files.updateMany({ where: { id: fid, owner_type: 'sku', owner_id: id, company_id: me.companyId, deleted_at: null }, data: { deleted_at: new Date() } });
    if (!count) throw missing('Image');
    await audit(this.db, me, 'IMAGE_REMOVED', 'sku', id, null);
    return { ok: true };
  }
  @Perm('company.edit') @Post('company/logo') @UseInterceptors(upload(2))
  async logo(@Me() me: Ctx, @UploadedFile() file: Upload) {
    const r = await this.save(me, file, 'company', me.companyId);
    await this.db.companies.update({ where: { id: me.companyId }, data: { logo_file_id: r.id } });
    await audit(this.db, me, 'LOGO_CHANGED', 'company', me.companyId, r.name);
    return { id: r.id };
  }

  /** <img> tags cannot send the company header, so access is checked from the file's own company. */
  @SignedIn() @Get('files/:id')
  async file(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Res() res: Response) {
    const r = await this.db.files.findFirst({ where: { id, deleted_at: null } });
    const member = r && (me.user.super || (await this.db.company_users.findFirst({ where: { company_id: r.company_id, user_id: me.user.id!, active: true } })));
    if (!r || !member) throw missing('File');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.type(r.mime).send(await this.storage.get(r.storage_key));
  }
}
