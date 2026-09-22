import { Module } from '@nestjs/common';
import { ContactsController } from './contacts.controller.js';
import { ContactsService } from './contacts.service.js';
import { LeadsController } from './leads.controller.js';

@Module({
  controllers: [ContactsController, LeadsController],
  providers: [ContactsService],
  exports: [ContactsService],
})
export class ContactsModule {}
