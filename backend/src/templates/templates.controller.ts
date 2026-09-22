import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { AccountTemplateDto, CampaignsTemplateDto } from './dto/save-template.dto.js';
import { TemplatesService } from './templates.service.js';

/** The dashboard saves emails here as they're written. */
@Controller('templates')
export class TemplatesController {
  constructor(private readonly templates: TemplatesService) {}

  @Get('campaigns')
  campaigns() {
    return this.templates.campaigns();
  }

  @Put('campaigns')
  saveCampaigns(@Body() dto: CampaignsTemplateDto) {
    return this.templates.saveCampaigns(dto);
  }

  @Get('accounts/:accountId')
  account(@Param('accountId') accountId: string) {
    return this.templates.account(accountId);
  }

  @Put('accounts/:accountId')
  saveAccount(@Param('accountId') accountId: string, @Body() dto: AccountTemplateDto) {
    return this.templates.saveAccount(accountId, dto);
  }
}
