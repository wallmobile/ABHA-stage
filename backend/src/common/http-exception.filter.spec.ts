import { HttpException, Logger } from '@nestjs/common';
import { AllExceptionsFilter } from './http-exception.filter';

const host = () => {
  const out: { status?: number; body?: Record<string, unknown> } = {};
  const res = { status: (s: number) => { out.status = s; return { json: (b: Record<string, unknown>) => { out.body = b; } }; } };
  const h = { switchToHttp: () => ({ getResponse: () => res, getRequest: () => ({ correlationId: 'c-1' }) }) };
  return { h: h as never, out };
};

describe('AllExceptionsFilter', () => {
  it('logs an unexpected error without its message, and tells the client nothing about it', () => {
    const spy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const { h, out } = host();
      const e = Object.assign(new Error('Invalid `prisma.patient.create()` invocation: fullName: "Asha Verma", note: "HIV positive"'), { code: 'P2002' });
      new AllExceptionsFilter().catch(e, h);
      expect(out.status).toBe(500);
      expect(out.body).toMatchObject({ message: 'Internal server error', correlationId: 'c-1' });
      const logged = spy.mock.calls.map((c) => String(c[0])).join('\n');
      expect(logged).toContain('[c-1] Error P2002');
      expect(logged).not.toMatch(/Asha|HIV|fullName|invocation/);
      expect(JSON.stringify(out.body)).not.toMatch(/Asha|HIV|prisma/);
    } finally {
      spy.mockRestore();
    }
  });

  it('passes a deliberate HTTP error to the client as written', () => {
    const { h, out } = host();
    new AllExceptionsFilter().catch(new HttpException({ message: 'Record not found', code: 'X' }, 404), h);
    expect(out.status).toBe(404);
    expect(out.body).toMatchObject({ message: 'Record not found', code: 'X' });
  });
});
