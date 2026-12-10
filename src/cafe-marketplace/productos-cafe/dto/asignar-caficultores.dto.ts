import { ArrayUnique, IsArray, IsInt } from 'class-validator';
import { Type } from 'class-transformer';

// Caficultores que cultivaron el café de este producto. Reemplaza la lista.
export class AsignarCaficultoresDto {
  @IsArray()
  @ArrayUnique()
  @Type(() => Number)
  @IsInt({ each: true })
  caficultorIds: number[];
}
