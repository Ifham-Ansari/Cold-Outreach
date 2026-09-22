import { Type } from 'class-transformer';
import { IsBoolean, IsDefined, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, ValidateNested } from 'class-validator';

export const ATTACHMENT_CHOICES = ['none', 'document', 'video'] as const;
export type AttachmentChoice = (typeof ATTACHMENT_CHOICES)[number];

/** One email being written. Subject and body may be empty while it's a draft. */
export class EmailTemplateDto {
  @IsString()
  @MaxLength(250)
  subject: string;

  @IsString()
  @MaxLength(20000)
  body: string;

  @IsIn(ATTACHMENT_CHOICES)
  attachmentChoice: AttachmentChoice;

  @IsOptional()
  @IsString()
  attachmentId?: string | null;
}

class SequenceStepsDto {
  @IsDefined()
  @ValidateNested()
  @Type(() => EmailTemplateDto)
  initial: EmailTemplateDto;

  /** The second version of the initial email. Left out by pages from before it existed; the saved one is kept. */
  @IsOptional()
  @ValidateNested()
  @Type(() => EmailTemplateDto)
  initial_2?: EmailTemplateDto;

  @IsDefined()
  @ValidateNested()
  @Type(() => EmailTemplateDto)
  followup_1: EmailTemplateDto;

  @IsDefined()
  @ValidateNested()
  @Type(() => EmailTemplateDto)
  followup_2: EmailTemplateDto;

  @IsDefined()
  @ValidateNested()
  @Type(() => EmailTemplateDto)
  followup_3: EmailTemplateDto;

  @IsDefined()
  @ValidateNested()
  @Type(() => EmailTemplateDto)
  followup_4: EmailTemplateDto;

  @IsDefined()
  @ValidateNested()
  @Type(() => EmailTemplateDto)
  followup_5: EmailTemplateDto;
}

/** A sender's two versions of the initial email and five follow-ups. */
export class AccountTemplateDto {
  @IsDefined()
  @ValidateNested()
  @Type(() => SequenceStepsDto)
  steps: SequenceStepsDto;

  /** Left out while the field holds an invalid value; the saved one is kept. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(600)
  delaySeconds?: number;
}

/** The email on the Campaigns page. */
export class CampaignsTemplateDto extends EmailTemplateDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(600)
  delaySeconds?: number;

  @IsOptional()
  @IsBoolean()
  skipAlreadySent?: boolean;
}
