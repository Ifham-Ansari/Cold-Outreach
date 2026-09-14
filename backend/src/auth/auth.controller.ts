import { Body, Controller, Post, SetMetadata } from '@nestjs/common';
import { IsString, MinLength } from 'class-validator';
import { IS_PUBLIC_KEY } from './auth.guard.js';
import { AuthService } from './auth.service.js';

class LoginDto {
  @IsString()
  username!: string;

  @IsString()
  @MinLength(1)
  password!: string;
}

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('login')
  @SetMetadata(IS_PUBLIC_KEY, true)
  login(@Body() dto: LoginDto) {
    return this.auth.login(dto.username, dto.password);
  }
}