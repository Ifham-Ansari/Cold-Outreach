import { Module } from '@nestjs/common';
import { AccountsModule } from './accounts/accounts.module.js';
import { AttachmentsModule } from './attachments/attachments.module.js';
import { AuthModule } from './auth/auth.module.js';
import { CampaignsModule } from './campaigns/campaigns.module.js';
import { CommonModule } from './common/common.module.js';
import { ContactsModule } from './contacts/contacts.module.js';
import { HealthController } from './health.controller.js';
import { TemplatesModule } from './templates/templates.module.js';

@Module({
  controllers: [HealthController],
  imports: [
    AuthModule,
    CommonModule,
    AccountsModule,
    ContactsModule,
    AttachmentsModule,
    CampaignsModule,
    TemplatesModule,
  ],
})
export class AppModule {}
