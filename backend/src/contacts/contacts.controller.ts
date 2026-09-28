/// <reference types="multer" />
import {
  BadRequestException,
  Body,
  Controller,
  DefaultValuePipe,
  Delete,
  Get,
  Param,
  ParseBoolPipe,
  ParseIntPipe,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ContactsService, LEAD_FILTER_STAGES, type LeadFilterStage } from './contacts.service.js';
import { WorkbookParseError } from './xlsx-parser.js';

@Controller('contacts')
export class ContactsController {
  constructor(private readonly contacts: ContactsService) {}

  /** Vercel rejects request bodies over 4.5 MB, which includes the multipart overhead. */
  @Post('upload')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 4 * 1024 * 1024 },
      defParamCharset: 'utf8',
    }),
  )
  async upload(@UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException('Choose an .xlsx file to upload.');
    if (!/\.xlsx$/i.test(file.originalname)) {
      throw new BadRequestException('Only .xlsx files are supported. In Excel use File → Save As → Excel Workbook (.xlsx).');
    }
    try {
      return await this.contacts.importWorkbook(file.originalname, file.buffer);
    } catch (err) {
      if (err instanceof WorkbookParseError) throw new BadRequestException(err.message);
      throw err;
    }
  }

  @Get()
  list() {
    return this.contacts.summaries();
  }

  /** One page of leads; `search` matches name or email, `status` is a lead stage (not_sent, sent, followup_1 … followup_5). */
  @Get(':id')
  page(
    @Param('id') id: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('pageSize', new DefaultValuePipe(100), ParseIntPipe) pageSize: number,
    @Query('search') search?: string,
    @Query('status') status?: string,
  ) {
    if (status && !LEAD_FILTER_STAGES.includes(status as LeadFilterStage)) {
      throw new BadRequestException(`Status must be one of: ${LEAD_FILTER_STAGES.join(', ')}.`);
    }
    return this.contacts.page(id, page, Math.min(Math.max(pageSize, 10), 500), {
      search: search ?? '',
      stage: (status || undefined) as LeadFilterStage | undefined,
    });
  }

  @Get(':id/range')
  range(
    @Param('id') id: string,
    @Query('from', ParseIntPipe) from: number,
    @Query('to', ParseIntPipe) to: number,
    @Query('skipAlreadySent', new DefaultValuePipe(true), ParseBoolPipe) skipAlreadySent: boolean,
  ) {
    return this.contacts.rangeStats(id, from, to, skipAlreadySent);
  }

  @Post(':id/sender')
  assignSender(@Param('id') id: string, @Body('accountId') accountId: string | null) {
    return this.contacts.assignSender(id, accountId || null);
  }

  @Post(':id/rows/:row/status')
  setRowStatus(
    @Param('id') id: string,
    @Param('row', ParseIntPipe) row: number,
    @Body('status') status: 'replied' | 'unsubscribed' | 'pending',
  ) {
    if (!['replied', 'unsubscribed', 'pending'].includes(status)) {
      throw new BadRequestException('Status must be replied, unsubscribed, or pending.');
    }
    return this.contacts.setRowStatus(id, row, status);
  }

  /** Deletes one lead from the file and the database; other rows keep their numbers. */
  @Delete(':id/rows/:row')
  deleteRow(@Param('id') id: string, @Param('row', ParseIntPipe) row: number) {
    return this.contacts.deleteRow(id, row);
  }

  @Delete(':id')
  async remove(@Param('id') id: string) {
    await this.contacts.remove(id);
    return { ok: true };
  }
}
