import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { LEAD_FILTER_STAGES, LEAD_OUTCOMES, type LeadFilterStage, type LeadOutcome } from '../contacts.service.js';

/** Search and filters for the Leads page. */
export class LeadsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(10)
  @Max(500)
  pageSize = 100;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsIn([...LEAD_OUTCOMES, 'none'])
  outcome?: LeadOutcome | 'none';

  @IsOptional()
  @IsIn(['yes', 'no'])
  replied?: 'yes' | 'no';

  @IsOptional()
  @IsIn(LEAD_FILTER_STAGES)
  stage?: LeadFilterStage;

  /** A sender id, or `none` for files without a sender. */
  @IsOptional()
  @IsString()
  senderId?: string;

  @IsOptional()
  @IsString()
  listId?: string;
}

/** The dashboard's time window and the browser's time zone. */
export class LeadStatsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(7)
  @Max(90)
  days = 30;

  /** Minutes, as from `Date.getTimezoneOffset()` in the browser. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(-840)
  @Max(840)
  tzOffset = 0;
}

export class LeadRepliedDto {
  @IsBoolean({ message: 'Replied must be true or false.' })
  replied: boolean;
}

export class LeadOutcomeDto {
  /** Null clears the outcome. */
  @IsOptional()
  @IsIn(LEAD_OUTCOMES, { message: `Outcome must be one of: ${LEAD_OUTCOMES.join(', ')}.` })
  outcome: LeadOutcome | null = null;
}
