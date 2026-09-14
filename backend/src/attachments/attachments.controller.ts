import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import { handleUpload, type HandleUploadBody } from '@vercel/blob/client';
import type { Request } from 'express';
import { RegisterAttachmentDto } from './dto/register-attachment.dto.js';
import {
  attachmentKindFor,
  AttachmentsService,
  MAX_ATTACHMENT_BYTES,
  unsupportedTypeMessage,
} from './attachments.service.js';

/**
 * Attachments are uploaded by the browser straight to Vercel Blob, because
 * Vercel Functions only accept request bodies up to 4.5 MB:
 * 1. `@vercel/blob/client` asks POST /attachments/upload-token for a short-lived token.
 * 2. The browser uploads the file to Blob with that token.
 * 3. The browser saves it here with POST /attachments.
 */
@Controller('attachments')
export class AttachmentsController {
  constructor(private readonly attachments: AttachmentsService) {}

  @Get()
  list() {
    return this.attachments.list();
  }

  @Post('upload-token')
  uploadToken(@Req() request: Request, @Body() body: HandleUploadBody) {
    return handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname) => {
        if (!attachmentKindFor(pathname)) throw new BadRequestException(unsupportedTypeMessage());
        return { maximumSizeInBytes: MAX_ATTACHMENT_BYTES, addRandomSuffix: true };
      },
    });
  }

  @Post()
  register(@Body() dto: RegisterAttachmentDto) {
    return this.attachments.register(dto.url, dto.originalName);
  }

  @Delete(':id')
  async remove(@Param('id') id: string) {
    await this.attachments.remove(id);
    return { ok: true };
  }
}
