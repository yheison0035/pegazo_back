import { PlatformLeadsService } from './platform-leads.service';
import type { LeadProfile } from './conversation-engine';

// Verifica la UNIFICACION DE BOTS: al terminar el registro por WhatsApp (DONE)
// se crea la cuenta con el MISMO camino del register web (AuthService
// .registerBusiness), y la simulacion del panel NO crea cuentas reales.

function fullProfileAtNit(): LeadProfile {
  return {
    vertical: 'SERVICIOS',
    sells: 'SERVICIOS',
    fullName: 'Ana Perez',
    idNumber: '123456',
    cellphone: '3001112233',
    companyEmail: 'nueva@example.com',
    // El bot guarda la fecha como DD/MM/YYYY (ver cleanBirthDate).
    birthDate: '20/05/1990',
    city: 'Medellin',
    companyName: 'Barberia Ana',
  };
}

function makeService(overrides: { registerBusiness?: jest.Mock } = {}) {
  const updateMock = jest
    .fn()
    .mockImplementation(({ data }) =>
      Promise.resolve({ id: 7, status: data.status || 'CALIFICADO' }),
    );
  const prisma = {
    platformLead: {
      findUnique: jest.fn().mockResolvedValue({
        id: 7,
        phone: '3001112233',
        status: 'EN_CURSO',
        step: 'REG_NIT',
        escalated: false,
        escalationReason: null,
        profile: fullProfileAtNit(),
        name: null,
        city: null,
        businessTypeLabel: null,
        vertical: 'SERVICIOS',
      }),
      update: updateMock,
    },
  };
  const registerBusiness =
    overrides.registerBusiness ||
    jest.fn().mockResolvedValue({
      data: { user: { company: { id: 999 } } },
    });
  const auth = { registerBusiness };
  const wa = {} as any;
  const mail = {} as any;
  const svc = new PlatformLeadsService(prisma as any, wa, mail, auth as any);
  return { svc, prisma, updateMock, registerBusiness };
}

describe('PlatformLeadsService · aprovisionamiento al terminar el registro', () => {
  it('canal real: al llegar a DONE crea la cuenta y guarda companyId en el perfil', async () => {
    const { svc, updateMock, registerBusiness } = makeService();
    // El cliente envia su NIT (ultimo dato) -> el motor pasa a DONE.
    const out = await svc.handleInbound('3001112233', { text: '900123456' });

    expect(registerBusiness).toHaveBeenCalledTimes(1);
    const dto = registerBusiness.mock.calls[0][0];
    expect(dto).toMatchObject({
      companyName: 'Barberia Ana',
      ownerName: 'Ana Perez',
      email: 'nueva@example.com',
      type: 'SERVICIOS',
      plan: 'ORBITA',
    });
    // Datos del alta propagados para precargar el perfil (cedula, NIT) y la fecha
    // convertida de DD/MM/YYYY a ISO. La CIUDAD NO se propaga (el perfil la pide
    // como departamento+ciudad; la completa el dueno en su perfil).
    expect(dto.ownerDocument).toBe('123456');
    expect(dto.ownerBirthdate).toBe('1990-05-20');
    expect(dto.nit).toBe('900123456');
    expect(dto.ownerCity).toBeUndefined();
    expect(Array.isArray(dto.enabledModules)).toBe(true);
    expect(dto.enabledModules).toEqual(
      expect.arrayContaining(['services', 'appointments', 'customers']),
    );
    // La contrasena es aleatoria y nunca vacia.
    expect(typeof dto.password).toBe('string');
    expect(dto.password.length).toBeGreaterThan(10);

    // El perfil persistido lleva el companyId de la cuenta creada.
    const savedProfile = updateMock.mock.calls[0][0].data.profile;
    expect(savedProfile.companyId).toBe(999);
    expect(savedProfile.accountCreatedAt).toBeTruthy();
    expect(out.terminal).toBe(true);

    // Igual que el register: entrega los accesos (link + correo + contrasena)
    // por el mismo chat, con la MISMA contrasena con que se creo la cuenta.
    expect(out.reply?.text).toMatch(/Ingresa aqui|Ingresa aquí/i);
    expect(out.reply?.text).toContain('/login');
    expect(out.reply?.text).toContain('nueva@example.com');
    expect(out.reply?.text).toContain(dto.password);

    // Ademas, la contrasena viaja SOLA como mensaje extra para copiarla de un
    // toque (el transporte la envia despues del mensaje principal).
    expect(out.extraMessages).toEqual([dto.password]);
  });

  it('si no se aprovisiona (correo existe), deja el mensaje generico sin accesos', async () => {
    const registerBusiness = jest
      .fn()
      .mockRejectedValue(new Error('Ya existe una cuenta con ese correo.'));
    const { svc } = makeService({ registerBusiness });
    const out = await svc.handleInbound('3001112233', { text: '900123456' });
    expect(out.reply?.text).not.toMatch(/Contrasena|Contraseña/i);
    expect(out.reply?.text).not.toContain('/login');
  });

  it('cada inbound resetea remindedAt (vuelve elegible al re-enganche)', async () => {
    const { svc, updateMock } = makeService();
    await svc.handleInbound('3001112233', { text: '900123456' });
    expect(updateMock.mock.calls[0][0].data.remindedAt).toBeNull();
  });

  it('simulacion del panel (provision:false) NO crea cuentas reales', async () => {
    const { svc, registerBusiness } = makeService();
    await svc.simulate({ phone: '3001112233', text: '900123456' });
    expect(registerBusiness).not.toHaveBeenCalled();
  });

  it('si el correo ya existe (registerBusiness lanza), no rompe el chat ni guarda companyId', async () => {
    const registerBusiness = jest
      .fn()
      .mockRejectedValue(new Error('Ya existe una cuenta con ese correo.'));
    const { svc, updateMock } = makeService({ registerBusiness });
    const out = await svc.handleInbound('3001112233', { text: '900123456' });
    expect(out.reply).toBeTruthy();
    const savedProfile = updateMock.mock.calls[0][0].data.profile;
    expect(savedProfile.companyId).toBeUndefined();
  });
});
