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

  /** Creates the campaign; the server sends it (see CampaignRunner) and pushes its progress over the socket. */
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
