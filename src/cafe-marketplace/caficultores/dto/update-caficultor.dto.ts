import { PartialType } from '@nestjs/mapped-types';
import { CreateCaficultorDto } from './create-caficultor.dto';

export class UpdateCaficultorDto extends PartialType(CreateCaficultorDto) {}
