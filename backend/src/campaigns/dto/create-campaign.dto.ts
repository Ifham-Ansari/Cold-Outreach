import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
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
  ValidateNested,
} from 'class-validator';
import { CAMPAIGN_STEPS, type CampaignStep, EMAIL_KEYS, type EmailKey } from '../sequence.js';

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

  @IsOptional()
  @IsString()
  @MaxLength(120)
  campaignName?: string;

  /**
   * The email to send: either version of the initial email (the default) or a
   * follow-up. A follow-up only goes to leads in the range that are due for it.
   */
  @IsOptional()
  @IsIn(EMAIL_KEYS)
  email?: EmailKey;
}

export class LeadRefDto {
  @IsString()
  @IsNotEmpty()
  listId: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  row: number;
}

/** Sends one step of the sequence to leads picked on the sender's page. */
export class StartStepDto extends EmailContentDto {
  @IsIn(CAMPAIGN_STEPS)
  step: CampaignStep;

  /** Which written email this is, e.g. `initial_2` for the second version of the initial email. Defaults to `step`. */
  @IsOptional()
  @IsIn(EMAIL_KEYS)
  email?: EmailKey;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10000)
  @ValidateNested({ each: true })
  @Type(() => LeadRefDto)
  leads: LeadRefDto[];

  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(600)
  delaySeconds: number;
}

export class TestEmailDto extends EmailContentDto {
  @IsEmail()
  to: string;

  /** Lead file whose first lead fills in the placeholders; defaults to the sender's first assigned file. */
  @IsOptional()
  @IsString()
  listId?: string | null;
}
