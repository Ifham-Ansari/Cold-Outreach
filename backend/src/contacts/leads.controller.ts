import { Body, Controller, Get, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ContactsService } from './contacts.service.js';
import { LeadOutcomeDto, LeadRepliedDto, LeadsQueryDto } from './dto/leads.dto.js';

/** The Leads page: every lead of every file, and how each one turned out. */
@Controller('leads')
export class LeadsController {
  constructor(private readonly contacts: ContactsService) {}

  @Get()
  list(@Query() query: LeadsQueryDto) {
    const { page, pageSize, ...filter } = query;
    return this.contacts.allLeads(page, pageSize, filter);
  }

  /** Marks a lead replied, or not: the same as Replied on the sender's Assigned leads page. */
  @Post(':listId/:row/replied')
  setReplied(@Param('listId') listId: string, @Param('row', ParseIntPipe) row: number, @Body() dto: LeadRepliedDto) {
    return this.contacts.setReplied(listId, row, dto.replied);
  }

  /** Sets (or clears, with null) a lead's outcome: conversation, won, lost or out of campaign. */
  @Post(':listId/:row/outcome')
  setOutcome(@Param('listId') listId: string, @Param('row', ParseIntPipe) row: number, @Body() dto: LeadOutcomeDto) {
    return this.contacts.setOutcome(listId, row, dto.outcome ?? null);
  }
}
