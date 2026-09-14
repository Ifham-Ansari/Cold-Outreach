import { IsNotEmpty, IsString, IsUrl, MaxLength } from 'class-validator';

export class RegisterAttachmentDto {
  @IsUrl({ protocols: ['https'], require_protocol: true })
  url: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  originalName: string;
}
