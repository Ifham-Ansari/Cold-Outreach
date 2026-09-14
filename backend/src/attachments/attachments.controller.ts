import {
  BadRequestException,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { UPLOADS_DIR } from '../common/paths.js';
import {
  ALLOWED_EXTENSIONS,
  attachmentKindFor,
  AttachmentsService,
  MAX_ATTACHMENT_BYTES,
} from './attachments.service.js';

@Controller('attachments')
export class AttachmentsController {
  constructor(private readonly attachments: AttachmentsService) {}

  @Get()
  list() {
    return this.attachments.list();
  }

  @Post()
  @UseInterceptors(
    FileInterceptor('file', {
      storage: multer.diskStorage({
        destination: UPLOADS_DIR,
        filename: (_req, file, cb) =>
          cb(null, `${randomUUID()}${extname(file.originalname).toLowerCase()}`),
      }),
      limits: { fileSize: MAX_ATTACHMENT_BYTES },
      defParamCharset: 'utf8',
      fileFilter: (_req, file, cb) => {
        if (attachmentKindFor(file.originalname)) return cb(null, true);
        const allowed = [...ALLOWED_EXTENSIONS.document, ...ALLOWED_EXTENSIONS.video].join(', ');
        cb(new BadRequestException(`Unsupported file type. Allowed: ${allowed}`), false);
      },
    }),
  )
  upload(@UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException('Choose a file to upload.');
    return this.attachments.register(file);
  }

  @Delete(':id')
  async remove(@Param('id') id: string) {
    await this.attachments.remove(id);
    return { ok: true };
  }
}
