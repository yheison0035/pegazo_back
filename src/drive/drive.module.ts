import { Global, Module } from '@nestjs/common';
import { DriveService } from './drive.service';

// Global para poder inyectar DriveService donde se necesite (inventario hoy;
// otros módulos en el futuro) sin re-importar el módulo.
@Global()
@Module({
  providers: [DriveService],
  exports: [DriveService],
})
export class DriveModule {}
