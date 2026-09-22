import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { BulkSendService } from './bulk-send.service.js';
import { BulkNotesDto, BulkTargetDto, StartBulkSendDto } from './dto/bulk-send.dto.js';

/** The Bulk Send page. Pause, resume and cancel use the campaign routes. */
@Controller('bulk-send')
export class BulkSendController {
  constructor(private readonly bulk: BulkSendService) {}

  /** Every sender with its settings, Last Sent Rows and newest bulk send. */
  @Get()
  overview() {
    return this.bulk.overview();
  }

  @Get(':accountId/preview')
  preview(@Param('accountId') accountId: string, @Query() query: BulkTargetDto) {
    return this.bulk.preview(accountId, query);
  }

  /** Saves the sender's notes. */
  @Put(':accountId/notes')
  saveNotes(@Param('accountId') accountId: string, @Body() dto: BulkNotesDto) {
    return this.bulk.saveNotes(accountId, dto.notes);
  }

  /** Starts (or schedules) the bulk send; the dashboard then calls POST /campaigns/:id/run until it finishes. */
  @Post(':accountId/start')
  start(@Param('accountId') accountId: string, @Body() dto: StartBulkSendDto) {
    return this.bulk.start(accountId, dto);
  }
}
