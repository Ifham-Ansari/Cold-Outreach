import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { AccountsService } from './accounts.service.js';
import { CreateAccountDto } from './dto/create-account.dto.js';

@Controller('accounts')
export class AccountsController {
  constructor(private readonly accounts: AccountsService) {}

  @Get()
  list() {
    return this.accounts.list();
  }

  /** Adds a sender, or updates it if the email is already saved. */
  @Post()
  save(@Body() dto: CreateAccountDto) {
    return this.accounts.save(dto);
  }

  @Post(':id/verify')
  async verify(@Param('id') id: string) {
    await this.accounts.verify(id);
    return { ok: true };
  }

  @Delete(':id')
  async remove(@Param('id') id: string) {
    await this.accounts.remove(id);
    return { ok: true };
  }
}
