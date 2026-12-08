import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import type { Env } from '../config/env';
import { AuthController } from './auth.controller';
import { AuthService, RESET_TOKEN_DELIVERY, type ResetTokenDelivery } from './auth.service';
import { JwtAuthGuard, PermissionsGuard } from './guards';

// No email/SMS provider is integrated yet: reset tokens are NOT delivered anywhere and are never logged.
// Replace this provider with a real sender before enabling password reset for users.
const unconfiguredDelivery: ResetTokenDelivery = {
  async send(target) {
    new Logger('PasswordReset').warn(`Reset requested for user ${target.userId} but no delivery channel is configured`);
  },
};

@Module({
  imports: [
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: Number(process.env.GLOBAL_RATE_LIMIT ?? 300) }]),
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        secret: config.get('JWT_ACCESS_SECRET', { infer: true }),
        signOptions: { algorithm: 'HS256' },
        verifyOptions: { algorithms: ['HS256'] },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    { provide: RESET_TOKEN_DELIVERY, useValue: unconfiguredDelivery },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
  exports: [AuthService],
})
export class AuthModule {}
