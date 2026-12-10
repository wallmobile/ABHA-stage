import type { NextFunction, Request, Response } from 'express';

/**
 * Headers for every API response. Responses carry patient data, so no cache (browser, proxy or CDN) may keep them,
 * and a browser must not guess a type for a file we served. Set first, so a handler that needs different headers
 * (for example a file download) can still override them. The API documentation page is left alone.
 */
export function responseHeaders(req: Request, res: Response, next: NextFunction) {
  if (!req.path.startsWith('/api/docs')) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
  }
  next();
}
