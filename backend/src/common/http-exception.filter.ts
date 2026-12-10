import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { safeErrorSummary } from './safe-error';

/** Consistent error envelope; never leaks stack traces or internals for 5xx. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request & { correlationId?: string }>();
    const status = exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    let message = 'Internal server error';
    let details: unknown;
    let extra: Record<string, unknown> = {};
    if (exception instanceof HttpException) {
      const body = exception.getResponse();
      if (typeof body === 'string') message = body;
      else {
        const b = body as { message?: unknown; code?: unknown; candidates?: unknown };
        // Only explicitly whitelisted structured fields are exposed to clients.
        if (typeof b.code === 'string') extra.code = b.code;
        if (b.candidates !== undefined) extra.candidates = b.candidates;
        if (Array.isArray(b.message)) {
          message = 'Validation failed';
          details = b.message;
        } else if (typeof b.message === 'string') message = b.message;
      }
    } else {
      // The message is not logged: it can repeat patient data (see safeErrorSummary).
      this.logger.error(`[${req.correlationId}] ${safeErrorSummary(exception)}`);
    }
    res.status(status).json({ statusCode: status, message, ...extra, details, correlationId: req.correlationId });
  }
}
