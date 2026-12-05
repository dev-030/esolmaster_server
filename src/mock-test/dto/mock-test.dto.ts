import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PartialType } from '@nestjs/mapped-types';
import { AwardingBody, EntryType, TaskType } from 'src/database/prisma-client/enums';

export const MOCK_SKILLS = ['LISTENING', 'READING', 'WRITING', 'SPEAKING'] as const;

export class MockTestSectionDto {
  @IsEnum(MOCK_SKILLS)
  skill: TaskType;

  @IsString()
  @MaxLength(160)
  title: string;

  @IsOptional()
  @IsString()
  @MaxLength(3000)
  instructions?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(240)
  timeLimit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  marks?: number;

  @IsOptional()
  @IsString()
  taskId?: string;

  @IsOptional()
  @IsObject()
  content?: Record<string, unknown>;
}

export class CreateMockTestDto {
  @IsString()
  @MaxLength(160)
  title: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @IsEnum(EntryType)
  entryType: EntryType;

  @IsOptional()
  @IsEnum(AwardingBody)
  awardingBody?: AwardingBody;

  @Type(() => Number)
  @IsInt()
  @Min(10)
  @Max(300)
  durationMinutes: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  passMark?: number;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => MockTestSectionDto)
  sections: MockTestSectionDto[];
}

export class UpdateMockTestDto extends PartialType(CreateMockTestDto) {}

export class SaveMockTestAnswerDto {
  @IsString()
  sectionId: string;

  @IsOptional()
  @IsString()
  questionId?: string;

  @IsOptional()
  answerData?: unknown;
}

class PreviewSectionDto {
  @IsString()
  @MaxLength(100)
  id: string;

  @IsIn(MOCK_SKILLS)
  skill: (typeof MOCK_SKILLS)[number];

  @IsString()
  @MaxLength(300)
  title: string;

  @IsArray()
  @ArrayMaxSize(200)
  questions: any[];
}

/** An unsaved mock and the admin's preview answers, marked without touching the database. */
export class PreviewMockResultDto {
  @IsString()
  @MaxLength(300)
  title: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  passMark?: number;

  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => PreviewSectionDto)
  sections: PreviewSectionDto[];

  @IsObject()
  answers: Record<string, unknown>;
}
