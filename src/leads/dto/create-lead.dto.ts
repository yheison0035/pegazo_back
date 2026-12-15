import {
  IsOptional,
  IsString,
  IsEnum,
  IsNumber,
  IsInt,
  IsDateString,
} from 'class-validator';
import { LeadStage, LeadInterest, PropertyKind } from '@prisma/client';

export class CreateLeadDto {
  @IsString()
  name: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsString()
  email?: string;

  @IsOptional()
  @IsEnum(LeadStage)
  stage?: LeadStage;

  @IsOptional()
  @IsEnum(LeadInterest)
  interest?: LeadInterest;

  @IsOptional()
  @IsString()
  source?: string;

  @IsOptional()
  @IsNumber()
  budgetMin?: number;

  @IsOptional()
  @IsNumber()
  budgetMax?: number;

  @IsOptional()
  @IsEnum(PropertyKind)
  desiredKind?: PropertyKind;

  @IsOptional()
  @IsString()
  desiredCity?: string;

  @IsOptional()
  @IsString()
  desiredZone?: string;

  @IsOptional()
  @IsInt()
  bedroomsMin?: number;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsInt()
  propertyId?: number;

  @IsOptional()
  @IsInt()
  agentId?: number;

  @IsOptional()
  @IsDateString()
  lastContactAt?: string;

  @IsOptional()
  @IsDateString()
  nextActionAt?: string;
}
