import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { CampaignsService } from './campaigns.service.js';
import { CreateCampaignDto, TestEmailDto } from './dto/create-campaign.dto.js';

@Controller('campaigns')
export class CampaignsController {
  constructor(private readonly campaigns: CampaignsService) {}

  @Get()
  list() {
    return this.campaigns.list();
  }

  /** Creates the campaign; the dashboard then calls POST /campaigns/:id/run until it finishes. */
  @Post()
  start(@Body() dto: CreateCampaignDto) {
    return this.campaigns.start(dto);
  }

  @Post('test')
  sendTest(@Body() dto: TestEmailDto) {
    return this.campaigns.sendTest(dto);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.campaigns.get(id);
  }

  /** Sends emails for up to 3 minutes, then returns so the request stays under Vercel's 5-minute limit. */
  @Post(':id/run')
  run(@Param('id') id: string) {
    return this.campaigns.run(id);
  }

  @Post(':id/cancel')
  cancel(@Param('id') id: string) {
    return this.campaigns.cancel(id);
  }
}
