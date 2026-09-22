import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { CampaignsService } from './campaigns.service.js';
import { CreateCampaignDto, StartStepDto, TestEmailDto } from './dto/create-campaign.dto.js';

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

  /** Sends one step of the sequence (initial email or a follow-up) to leads picked on a sender's page. */
  @Post('step')
  startStep(@Body() dto: StartStepDto) {
    return this.campaigns.startStep(dto);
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

  /** Stops before the next email; resume carries on from the next row. */
  @Post(':id/pause')
  pause(@Param('id') id: string) {
    return this.campaigns.pause(id);
  }

  @Post(':id/resume')
  resume(@Param('id') id: string) {
    return this.campaigns.resume(id);
  }
}
