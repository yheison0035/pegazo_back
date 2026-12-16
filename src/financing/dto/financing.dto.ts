import {
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

// Registrar el DESEMBOLSO de una venta financiada (ADDI/Sistecrédito…). La
// entidad gira el dinero menos su comisión. El dueño indica cuánto le retuvieron
// (commission) o, si prefiere, cuánto le llegó neto (netAmount); el otro se
// deriva del total de la venta. El neto entra como dinero recibido ese día.
export class RegisterDisbursementDto {
  // Comisión retenida por la entidad (en pesos). Opcional si se envía netAmount.
  @IsOptional()
  @IsNumber()
  @Min(0)
  commission?: number;

  // Neto efectivamente recibido (en pesos). Opcional si se envía commission.
  @IsOptional()
  @IsNumber()
  @Min(0)
  netAmount?: number;

  // Medio por el que entró el giro (banco por defecto). No se permite CREDITO.
  @IsOptional()
  @IsIn(['EFECTIVO', 'BANCOLOMBIA', 'TRANSFERENCIA', 'DATAFONO'])
  method?: string;

  // Fecha real del desembolso (ISO). Por defecto, hoy.
  @IsOptional()
  @IsString()
  paidAt?: string;

  // Referencia/comprobante del giro de la entidad (opcional).
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reference?: string;
}
