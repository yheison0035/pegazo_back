import { Injectable, Logger } from '@nestjs/common';
import { JWT } from 'google-auth-library';

// Integración con Google Drive mediante una CUENTA DE SERVICIO (service account).
// Sirve para crear la carpeta de un producto automáticamente al crearlo. Las
// credenciales llegan por variable de entorno (GOOGLE_DRIVE_SA_JSON), nunca en
// el repo. Si no hay credenciales, el servicio queda DESACTIVADO y todo sigue
// funcionando igual (la creación de carpetas es "best-effort").
//
// La carpeta se crea DENTRO de la carpeta padre que cada empresa configure
// (Company.driveParentFolderId) y hereda sus permisos, así el cliente y la IA
// de contenido la ven automáticamente.
const SCOPES = ['https://www.googleapis.com/auth/drive'];

@Injectable()
export class DriveService {
  private readonly logger = new Logger('DriveService');
  private jwt: JWT | null = null;
  private loaded = false;

  private getClient(): JWT | null {
    if (this.loaded) return this.jwt;
    this.loaded = true;

    const raw = process.env.GOOGLE_DRIVE_SA_JSON;
    if (!raw) {
      this.jwt = null;
      return null;
    }
    try {
      // Admite el JSON crudo o en base64 (más cómodo para variables de entorno).
      const text = raw.trim().startsWith('{')
        ? raw
        : Buffer.from(raw, 'base64').toString('utf8');
      const creds = JSON.parse(text);
      if (!creds.client_email || !creds.private_key) {
        this.logger.warn('GOOGLE_DRIVE_SA_JSON sin client_email/private_key');
        this.jwt = null;
        return null;
      }
      this.jwt = new JWT({
        email: creds.client_email,
        key: creds.private_key,
        scopes: SCOPES,
      });
    } catch (e) {
      this.logger.error('GOOGLE_DRIVE_SA_JSON inválido: ' + String(e));
      this.jwt = null;
    }
    return this.jwt;
  }

  /** ¿Está configurada la cuenta de servicio? */
  isEnabled(): boolean {
    return this.getClient() != null;
  }

  /**
   * Crea una carpeta dentro de `parentId` y devuelve su id y URL. Lanza si falla
   * (el llamador decide si lo ignora). Devuelve null si el servicio no está
   * configurado.
   */
  async createFolder(
    parentId: string,
    name: string,
  ): Promise<{ id: string; url: string } | null> {
    const client = this.getClient();
    if (!client || !parentId) return null;

    const { token } = await client.getAccessToken();
    if (!token) throw new Error('No se pudo obtener token de Google');

    const res = await fetch(
      'https://www.googleapis.com/drive/v3/files?fields=id,webViewLink&supportsAllDrives=true',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name,
          mimeType: 'application/vnd.google-apps.folder',
          parents: [parentId],
        }),
      },
    );

    if (!res.ok) {
      const t = await res.text().catch(() => '');
      throw new Error(`Drive ${res.status}: ${t.slice(0, 300)}`);
    }

    const data: any = await res.json();
    const id = data?.id;
    if (!id) throw new Error('Drive no devolvió id de carpeta');
    const url =
      data?.webViewLink || `https://drive.google.com/drive/folders/${id}`;
    return { id, url };
  }
}
