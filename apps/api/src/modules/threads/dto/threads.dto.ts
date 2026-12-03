import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import { GlobalRole } from '@smart-lms/shared';

export class ThreadQueryFilterDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  lessonId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  assignmentId?: string;
}

export class CreateContextualThreadDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  lessonId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  assignmentId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  parentId?: string;

  @ApiPropertyOptional({ example: 'Clarification on Raft Election Timeout randomization', maxLength: 255 })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(255)
  title?: string;

  @ApiProperty({ example: 'Should the election timeout reset on AppendEntries with empty entries?' })
  @IsString()
  @MinLength(1)
  @MaxLength(20000)
  bodyMarkdown!: string;
}

export class ModerateContextualThreadDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isInstructorEndorsed?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isResolved?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isPinned?: boolean;
}

export class ThreadAuthorSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  fullName!: string;

  @ApiProperty({ enum: Object.values(GlobalRole) })
  role!: GlobalRole;
}

export class ContextualThreadNodeDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  sectionId!: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  lessonId!: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  assignmentId!: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  parentId!: string | null;

  @ApiProperty({ type: () => ThreadAuthorSummaryDto })
  author!: ThreadAuthorSummaryDto;

  @ApiPropertyOptional({ nullable: true })
  title!: string | null;

  @ApiProperty()
  bodyMarkdown!: string;

  @ApiProperty()
  isInstructorEndorsed!: boolean;

  @ApiProperty()
  isResolved!: boolean;

  @ApiProperty()
  isPinned!: boolean;

  @ApiProperty()
  upvotesCount!: number;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;

  @ApiProperty({ type: () => [ContextualThreadNodeDto] })
  replies!: ContextualThreadNodeDto[];
}
