import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { PROVIDERS, type Provider } from '../smtp-presets.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateAccountDto {
  @IsIn(PROVIDERS)
  provider: Provider;

  // One validator per field, so each problem is reported once.
  @Transform(trim)
  @IsEmail({}, { message: ({ value }) => (value ? 'Enter a valid email address.' : 'Email is required.') })
  email: string;

  /** Not trimmed: spaces can be part of a password. It can't be only spaces. */
  @Matches(/\S/, { message: 'Password is required.' })
  password: string;

  /** The sender's name, shown with the account and to recipients. */
  @Transform(trim)
  @Length(1, 100, {
    message: ({ value }) =>
      typeof value === 'string' && value.length > 100 ? 'Name must be 100 characters or fewer.' : 'Name is required.',
  })
  fromName: string;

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
