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

  /** Starts sending in the background; poll GET /campaigns/:id for progress. */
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

  @Post(':id/cancel')
  cancel(@Param('id') id: string) {
    return this.campaigns.cancel(id);
  }
}
