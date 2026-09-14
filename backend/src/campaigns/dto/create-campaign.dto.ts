import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

class EmailContentDto {
  @IsString()
  @IsNotEmpty()
  accountId: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(250)
  subject: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(20000)
  body: string;

  @IsOptional()
  @IsString()
  attachmentId?: string | null;
}

export class CreateCampaignDto extends EmailContentDto {
  @IsString()
  @IsNotEmpty()
  listId: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  fromRow: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  toRow: number;

  /** Pause between two emails. Sending too fast gets Gmail/Zoho accounts throttled. */
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(600)
  delaySeconds: number;

  @IsBoolean()
  skipAlreadySent: boolean;
}

export class TestEmailDto extends EmailContentDto {
  @IsEmail()
  to: string;
}
