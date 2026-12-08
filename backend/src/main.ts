import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module';
import { configureApp, setupSwagger } from './app.setup';
import type { Env } from './config/env';
import { parseTrustProxy } from './common/trust-proxy';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const config = app.get(ConfigService<Env, true>);
  configureApp(app, config.get('CORS_ORIGINS', { infer: true }), parseTrustProxy(config.get('TRUST_PROXY', { infer: true })));
  if (config.get('NODE_ENV', { infer: true }) !== 'production') setupSwagger(app);
  app.enableShutdownHooks();
  await app.listen(config.get('API_PORT', { infer: true }));
}

void bootstrap();
