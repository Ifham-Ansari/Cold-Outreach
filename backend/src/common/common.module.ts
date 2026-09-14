import { Global, Module } from '@nestjs/common';
import { CryptoService } from './crypto.service.js';
import { MailerService } from './mailer.service.js';

@Global()
@Module({
  providers: [CryptoService, MailerService],
  exports: [CryptoService, MailerService],
})
export class CommonModule {}
