import { ArrayUnique, IsArray, IsInt } from 'class-validator';
import { Type } from 'class-transformer';

// Productos (ids de Inventory) de la colección, en el orden en que se muestran.
// Reemplaza la lista completa: un arreglo vacío deja la colección sin productos.
export class AsignarProductosDto {
  @IsArray()
  @ArrayUnique()
  @Type(() => Number)
  @IsInt({ each: true })
  inventoryIds: number[];
}
