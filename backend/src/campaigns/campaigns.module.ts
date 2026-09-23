import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module.js';
import { AttachmentsModule } from '../attachments/attachments.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { ContactsModule } from '../contacts/contacts.module.js';
import { TemplatesModule } from '../templates/templates.module.js';
import { BulkSendController } from './bulk-send.controller.js';
import { BulkSendService } from './bulk-send.service.js';
import { CampaignEvents } from './campaign-events.js';
import { CampaignRunner } from './campaign-runner.js';
import { CampaignsController } from './campaigns.controller.js';
import { CampaignsGateway } from './campaigns.gateway.js';
import { CampaignsService } from './campaigns.service.js';
import { OutreachController } from './outreach.controller.js';
import { OutreachService } from './outreach.service.js';

@Module({
  imports: [AuthModule, AccountsModule, ContactsModule, AttachmentsModule, TemplatesModule],
  controllers: [CampaignsController, OutreachController, BulkSendController],
  providers: [CampaignEvents, CampaignsService, CampaignRunner, CampaignsGateway, OutreachService, BulkSendService],
})
export class CampaignsModule {}
