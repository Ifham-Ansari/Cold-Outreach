/// <reference types="multer" />
import {
  BadRequestException,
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
import { ContactsService } from './contacts.service.js';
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

  @Get(':id')
  page(
    @Param('id') id: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('pageSize', new DefaultValuePipe(100), ParseIntPipe) pageSize: number,
  ) {
    return this.contacts.page(id, page, Math.min(Math.max(pageSize, 10), 500));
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

  @Delete(':id')
  async remove(@Param('id') id: string) {
    await this.contacts.remove(id);
    return { ok: true };
  }
}
