import { BadRequestException, Controller, DefaultValuePipe, Get, Param, ParseIntPipe, Query } from '@nestjs/common';
import { OutreachService } from './outreach.service.js';
import { CAMPAIGN_STEPS, type CampaignStep } from './sequence.js';

/** Read-only campaign progress per sender. Emails are sent through POST /campaigns/step. */
@Controller('outreach')
export class OutreachController {
  constructor(private readonly outreach: OutreachService) {}

  @Get()
  overview() {
    return this.outreach.overview();
  }

  @Get(':accountId')
  account(@Param('accountId') accountId: string) {
    return this.outreach.account(accountId);
  }

  @Get(':accountId/eligible')
  eligible(@Param('accountId') accountId: string, @Query('step') step: string) {
    if (!CAMPAIGN_STEPS.includes(step as CampaignStep)) {
      throw new BadRequestException(`step must be one of: ${CAMPAIGN_STEPS.join(', ')}`);
    }
    return this.outreach.eligible(accountId, step as CampaignStep);
  }

  @Get(':accountId/failed')
  failed(@Param('accountId') accountId: string, @Query('step') step: string) {
    if (!CAMPAIGN_STEPS.includes(step as CampaignStep)) {
      throw new BadRequestException(`step must be one of: ${CAMPAIGN_STEPS.join(', ')}`);
    }
    return this.outreach.failed(accountId, step as CampaignStep);
  }

  @Get(':accountId/files/:listId')
  file(
    @Param('accountId') accountId: string,
    @Param('listId') listId: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('pageSize', new DefaultValuePipe(100), ParseIntPipe) pageSize: number,
    @Query('state') state?: string,
  ) {
    if (state && state !== 'failed') throw new BadRequestException('state must be failed.');
    return this.outreach.file(accountId, listId, page, Math.min(Math.max(pageSize, 10), 500), state === 'failed' ? state : undefined);
  }
}
