import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { correlationId } from './common/correlation-id.middleware';
import { buildOriginMatcher } from './common/cors-origins';
import { AllExceptionsFilter } from './common/http-exception.filter';
import { responseHeaders } from './common/response-headers';

export function configureApp(app: INestApplication, corsOrigins: string[] = [], trustProxy: string | number | false = 'loopback') {
  // Without this the web portal's users all look like one client (its server) to the rate limiter and audit log.
  (app.getHttpAdapter().getInstance() as { set(key: string, value: unknown): void }).set('trust proxy', trustProxy);
  app.use(correlationId);
  app.use(responseHeaders);
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new AllExceptionsFilter());
  const allowed = buildOriginMatcher(corsOrigins);
  app.enableCors({
    // Refused origins get no CORS headers, so the browser blocks the response.
    origin: (origin: string | undefined, cb: (err: Error | null, allow?: boolean) => void) => cb(null, allowed(origin)),
    credentials: true,
  });
}

export function setupSwagger(app: INestApplication) {
  const doc = new DocumentBuilder().setTitle('Hospital Platform API').setVersion('0.1.0').addBearerAuth().build();
  SwaggerModule.setup('api/docs', app, SwaggerModule.createDocument(app, doc));
}
