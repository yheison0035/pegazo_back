import { PartialType } from '@nestjs/mapped-types';
import { CreateProcesoPasoDto } from './create-proceso-paso.dto';

export class UpdateProcesoPasoDto extends PartialType(CreateProcesoPasoDto) {}
