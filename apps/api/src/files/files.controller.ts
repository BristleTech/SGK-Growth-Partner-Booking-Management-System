import { Controller, Get, Inject, Param, Res } from '@nestjs/common';
import { Response } from 'express';
import { ApiError } from '../errors/api-error';
import { FILE_STORAGE, FileStorage } from './file-storage';
import { FileLinkService } from './file-links';
import { MIME, detectFileType } from './file-type';

/** Serves a private file for an unexpired signed link: inline only, never cached (P3-17). */
@Controller('files')
export class FilesController {
  constructor(private readonly links: FileLinkService, @Inject(FILE_STORAGE) private readonly storage: FileStorage) {}

  @Get(':token')
  async serve(@Param('token') token: string, @Res() res: Response): Promise<void> {
    const link = this.links.verify(token);
    if (!link) throw new ApiError('NOT_FOUND', undefined, 'This link has expired. Open the document again.');
    const content = await this.storage.get(link.k).catch(() => {
      throw new ApiError('NOT_FOUND');
    });
    const detected = detectFileType(content);
    const mime = link.m === 'auto' ? (detected ? MIME[detected] : 'application/octet-stream') : link.m;
    res.setHeader('Content-Type', mime);
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Cache-Control', 'no-store, private');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'");
    res.send(content);
  }
}
