import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module.js';
import { AttachmentsModule } from '../attachments/attachments.module.js';
import { ContactsModule } from '../contacts/contacts.module.js';
import { TemplatesModule } from '../templates/templates.module.js';
import { BulkSendController } from './bulk-send.controller.js';
import { BulkSendService } from './bulk-send.service.js';
import { CampaignsController } from './campaigns.controller.js';
import { CampaignsService } from './campaigns.service.js';
import { OutreachController } from './outreach.controller.js';
import { OutreachService } from './outreach.service.js';

@Module({
  imports: [AccountsModule, ContactsModule, AttachmentsModule, TemplatesModule],
  controllers: [CampaignsController, OutreachController, BulkSendController],
  providers: [CampaignsService, OutreachService, BulkSendService],
})
export class CampaignsModule {}
