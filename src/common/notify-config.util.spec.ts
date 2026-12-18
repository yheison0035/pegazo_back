import { resolveLocalNotify, mergeLocalNotify } from './notify-config.util';

describe('notify-config.util', () => {
  describe('resolveLocalNotify', () => {
    it('sin config: citas activas por defecto; fiado hereda la empresa (on)', () => {
      const r = resolveLocalNotify(null, { creditRemindersEnabled: true });
      expect(r.appointments).toEqual({
        waReminder: true,
        waConfirm: true,
        emailReminder: true,
      });
      expect(r.credits.emailReminder).toBe(true);
    });

    it('sin config: fiado hereda la empresa (off)', () => {
      const r = resolveLocalNotify(null, { creditRemindersEnabled: false });
      expect(r.credits.emailReminder).toBe(false);
      // Las citas siguen activas por defecto aunque el fiado esté apagado.
      expect(r.appointments.waReminder).toBe(true);
    });

    it('solo apaga el canal exactamente puesto en false', () => {
      const r = resolveLocalNotify(
        { appointments: { waConfirm: false }, credits: { emailReminder: true } },
        { creditRemindersEnabled: false },
      );
      expect(r.appointments.waConfirm).toBe(false);
      expect(r.appointments.waReminder).toBe(true);
      expect(r.appointments.emailReminder).toBe(true);
      // El local puede ENCENDER el fiado aunque la empresa lo tenga apagado.
      expect(r.credits.emailReminder).toBe(true);
    });

    it('ignora basura y valores no booleanos', () => {
      const r = resolveLocalNotify(
        { appointments: { waReminder: 'si' as any }, otra: 1 } as any,
        null,
      );
      expect(r.appointments.waReminder).toBe(true);
    });
  });

  describe('mergeLocalNotify', () => {
    it('mezcla sin pisar las claves que no vienen en el parche', () => {
      const base = {
        appointments: { waReminder: false, waConfirm: true },
        credits: { emailReminder: false },
      };
      const merged: any = mergeLocalNotify(base, {
        appointments: { waReminder: true },
      });
      expect(merged.appointments.waReminder).toBe(true);
      expect(merged.appointments.waConfirm).toBe(true);
      expect(merged.credits.emailReminder).toBe(false);
    });

    it('solo acepta booleanos de claves conocidas', () => {
      const merged: any = mergeLocalNotify(
        {},
        {
          appointments: { waConfirm: 'x', emailReminder: true },
          credits: { emailReminder: 1 },
          hack: { foo: true },
        },
      );
      expect(merged.appointments.emailReminder).toBe(true);
      expect(merged.appointments.waConfirm).toBeUndefined();
      expect(merged.credits.emailReminder).toBeUndefined();
      expect(merged.hack).toBeUndefined();
    });
  });
});
