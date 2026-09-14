import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { PROVIDERS, type Provider } from '../smtp-presets.js';

export class CreateAccountDto {
  @IsIn(PROVIDERS)
  provider: Provider;

  @IsEmail()
  email: string;

  @IsString()
  @IsNotEmpty()
  password: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  fromName?: string;

  @ValidateIf((dto: CreateAccountDto) => dto.provider === 'custom')
  @IsString()
  @IsNotEmpty()
  host?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  port?: number;

  @IsOptional()
  @IsBoolean()
  secure?: boolean;
}
