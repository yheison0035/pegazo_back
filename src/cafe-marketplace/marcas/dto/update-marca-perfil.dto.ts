import { OmitType, PartialType } from '@nestjs/mapped-types';
import { CreateMarcaPerfilDto } from './create-marca-perfil.dto';

// El local de una marca no cambia: para "mover" una marca se crea otra.
export class UpdateMarcaPerfilDto extends PartialType(
  OmitType(CreateMarcaPerfilDto, ['localId'] as const),
) {}
