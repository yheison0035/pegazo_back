import {
  startConversation,
  handleMessage,
  accountReadyReply,
  ConversationState,
  UserInput,
} from './conversation-engine';

// Tests de la maquina de estados del bot de captacion (motor puro, sin red ni
// BD). Cubre el flujo feliz hasta DONE, la navegacion (menu/anterior), entradas
// no soportadas, el atajo de "hablar con una persona" y el camino atipico.

function step(state: ConversationState, input: UserInput) {
  const res = handleMessage(state, input);
  return res;
}

describe('conversation-engine · maquina de estados', () => {
  it('startConversation abre en ASK_BUSINESS con opciones y no es terminal', () => {
    const s = startConversation();
    expect(s.state.step).toBe('ASK_BUSINESS');
    expect(s.reply.options?.length).toBeGreaterThan(0);
    expect(s.terminal).toBe(false);
  });

  it('elegir un rubro fija la vertical y avanza a ASK_SELLS', () => {
    const start = startConversation();
    const r = step(start.state, { optionId: 'SERVICIOS' });
    expect(r.state.profile.vertical).toBe('SERVICIOS');
    expect(r.state.step).toBe('ASK_SELLS');
  });

  it('entrada no soportada (audio/imagen) no avanza: repite el paso', () => {
    const start = startConversation();
    const r = step(start.state, { unsupported: true });
    expect(r.state.step).toBe('ASK_BUSINESS');
    expect(r.reply.text).toMatch(/texto|botones/i);
  });

  it('"menu" reinicia al menu principal y limpia el perfil', () => {
    const start = startConversation();
    const a = step(start.state, { optionId: 'SERVICIOS' });
    const r = step(a.state, { text: 'menu' });
    expect(r.state.step).toBe('ASK_BUSINESS');
    expect(r.state.profile.vertical).toBeUndefined();
  });

  it('"anterior" regresa al paso previo', () => {
    const start = startConversation();
    const a = step(start.state, { optionId: 'SERVICIOS' }); // -> ASK_SELLS
    const b = step(a.state, { optionId: 'SERVICIOS' }); // -> ASK_LOCALS
    const back = step(b.state, { text: 'anterior' });
    expect(back.state.step).toBe('ASK_SELLS');
  });

  it('pedir una persona escala a HANDOFF (terminal) fuera del registro', () => {
    const start = startConversation();
    const r = step(start.state, { text: 'quiero hablar con una persona' });
    expect(r.state.step).toBe('HANDOFF');
    expect(r.terminal).toBe(true);
    expect(r.state.escalated).toBe(true);
  });

  it('flujo feliz completo llega a DONE con los datos de registro capturados', () => {
    let st = startConversation().state;
    const feed = (input: UserInput) => {
      st = handleMessage(st, input).state;
    };
    feed({ optionId: 'SERVICIOS' }); // ASK_SELLS
    feed({ optionId: 'SERVICIOS' }); // ASK_LOCALS
    feed({ optionId: 'UNA' }); // ASK_PAIN
    feed({ optionId: 'FACTURAR' }); // ASK_CURRENT
    feed({ optionId: 'EXCEL' }); // ASK_NAME
    feed({ text: 'Ana' }); // ASK_CITY
    feed({ text: 'Bogota' }); // SUMMARY
    feed({ optionId: 'REG_SI' }); // REG_FULLNAME
    feed({ text: 'Ana Perez Gomez' }); // REG_ID
    feed({ text: '1039281123' }); // REG_CELL
    feed({ text: '3001112233' }); // REG_EMAIL
    feed({ text: 'ana@example.com' }); // REG_BIRTH
    feed({ text: '01/01/1990' }); // REG_COMPANY
    feed({ text: 'Barberia Ana' }); // REG_NIT
    const last = handleMessage(st, { text: '900123456' }); // DONE

    expect(last.state.step).toBe('DONE');
    expect(last.terminal).toBe(true);
    const p = last.state.profile;
    expect(p).toMatchObject({
      vertical: 'SERVICIOS',
      sells: 'SERVICIOS',
      fullName: 'Ana Perez Gomez',
      companyEmail: 'ana@example.com',
      companyName: 'Barberia Ana',
    });
  });

  it('negocio no listado y no reconocido -> ASK_BUSINESS_OTHER -> SUMMARY marcado NUEVO_TIPO', () => {
    const start = startConversation();
    const other = step(start.state, { optionId: 'OTRO' });
    expect(other.state.step).toBe('ASK_BUSINESS_OTHER');
    const r = step(other.state, { text: 'zzz qqq plutonio' });
    expect(r.state.step).toBe('SUMMARY');
    expect(r.state.escalationReason).toMatch(/Crear vertical nuevo/i);
  });

  it('accountReadyReply entrega el link de acceso, correo y contrasena', () => {
    const r = accountReadyReply({ fullName: 'Ana Perez' } as any, {
      loginUrl: 'https://pegazo.co/login',
      email: 'ana@example.com',
      password: 'abc123XYZ',
    });
    expect(r.text).toContain('https://pegazo.co/login');
    expect(r.text).toContain('ana@example.com');
    expect(r.text).toContain('abc123XYZ');
    expect(r.text).toMatch(/Ana/); // saluda por el nombre
    expect(r.text).toMatch(/cambiar.*contrase|cambiarla/i); // sugiere cambiarla
  });

  it('cuenta ya creada: si vuelve a escribir, invita a dejar su duda (sin credenciales/pago)', () => {
    const r = handleMessage(
      { step: 'DONE', profile: { companyId: 123 } as any, escalated: false },
      { text: 'hola, una pregunta' },
    );
    expect(r.reply.text).toMatch(/duda/i);
    expect(r.reply.text).toMatch(/persona de nuestro equipo/i);
    // Ya NO promete crear credenciales ni coordinar el pago.
    expect(r.reply.text).not.toMatch(/credencial/i);
    expect(r.reply.text).not.toMatch(/pago/i);
  });

  it('escalado SIN cuenta: avisa que una persona escribirá (sin hablar de credenciales/pago)', () => {
    const r = handleMessage(
      { step: 'HANDOFF', profile: {} as any, escalated: true },
      { text: 'sigo esperando' },
    );
    expect(r.reply.text).toMatch(/persona de nuestro equipo/i);
    expect(r.reply.text).not.toMatch(/credencial/i);
    expect(r.reply.text).not.toMatch(/coordinen el pago/i);
  });

  it('accountReadyReply avisa que la contrasena va sola en el siguiente mensaje', () => {
    const r = accountReadyReply({ fullName: 'Ana Perez' } as any, {
      loginUrl: 'https://pegazo.co/login',
      email: 'ana@example.com',
      password: 'abc123XYZ',
    });
    expect(r.text).toMatch(/siguiente mensaje/i);
    expect(r.text).toMatch(/copi/i);
  });

  it('durante el registro, "humano" NO escala (no pierde los datos en curso)', () => {
    // Avanzamos hasta REG_ID y luego el cliente escribe "humano".
    let st = startConversation().state;
    const feed = (input: UserInput) => {
      st = handleMessage(st, input).state;
    };
    feed({ optionId: 'TIENDA' });
    feed({ optionId: 'PRODUCTOS' });
    feed({ optionId: 'UNA' });
    feed({ optionId: 'INVENTARIO' });
    feed({ optionId: 'CUADERNO' });
    feed({ text: 'Juan' });
    feed({ text: 'Medellin' });
    feed({ optionId: 'REG_SI' }); // REG_FULLNAME
    feed({ text: 'Juan Perez' }); // REG_ID
    const r = handleMessage(st, { text: 'humano' });
    // Sigue en el registro, no pasa a HANDOFF.
    expect(r.state.step.startsWith('REG_')).toBe(true);
    expect(r.state.step).not.toBe('HANDOFF');
  });
});
