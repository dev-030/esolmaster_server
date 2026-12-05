import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

export class StartAttemptDto {
  @IsString()
  @IsNotEmpty()
  scheduledTaskId!: string;
}

export class SubmitAnswerDto {
  @IsString()
  @IsNotEmpty()
  questionId!: string;

  @IsNotEmpty()
  answerData!: any; // Can be string, number, or object depending on question type
}
export class WritingCheckDto {
  @IsString()
  @IsNotEmpty()
  questionId!: string;

  // Caps protect the free Gemini tier; L2 asks for at most ~350 words.
  @IsString()
  @MaxLength(6000)
  text!: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  paragraphIndex?: number;

  @IsOptional()
  @IsBoolean()
  finish?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(3000, { each: true })
  previousParagraphs?: string[];
}
