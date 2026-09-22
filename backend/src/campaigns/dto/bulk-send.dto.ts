import { Type } from 'class-transformer';
import { IsIn, IsInt, IsISO8601, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { EMAIL_KEYS, type EmailKey } from '../sequence.js';

/** One step of the sequence to a row range of one of the sender's lead files. */
export class BulkTargetDto {
  @IsString()
  @IsNotEmpty()
  listId: string;

  /** The email to send: either version of the initial email, or a follow-up. */
  @IsIn(EMAIL_KEYS)
  step: EmailKey;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  fromRow: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  toRow: number;

  /** When sending starts; left out (or null) to start right away. */
  @IsOptional()
  @IsISO8601()
  startAt?: string | null;
}

/** Free-text notes about a sender, shown on the Bulk Send page. */
export class BulkNotesDto {
  @IsString()
  @MaxLength(2000, { message: 'Notes must be 2,000 characters or fewer.' })
  notes: string;
}

export class StartBulkSendDto extends BulkTargetDto {
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(600)
  delaySeconds: number;
}
