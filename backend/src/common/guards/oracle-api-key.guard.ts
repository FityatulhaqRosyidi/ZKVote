import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'node:crypto';
import { resolveRequiredSecret } from '../config/security-config.util';

@Injectable()
export class OracleApiKeyGuard implements CanActivate {
  constructor(private readonly configService: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
    }>();

    const rawHeader =
      request.headers['x-oracle-api-key'] ?? request.headers['authorization'];
    const providedKey = Array.isArray(rawHeader)
      ? rawHeader[0]
      : rawHeader?.replace(/^Bearer\s+/i, '');

    const expectedKey = resolveRequiredSecret(
      this.configService,
      'ORACLE_API_KEY',
      { minLength: 16 },
    );

    if (!providedKey) {
      throw new UnauthorizedException('Oracle API key diperlukan');
    }

    const providedBuf = Buffer.from(providedKey);
    const expectedBuf = Buffer.from(expectedKey);

    if (
      providedBuf.length !== expectedBuf.length ||
      !timingSafeEqual(providedBuf, expectedBuf)
    ) {
      throw new UnauthorizedException('Oracle API key tidak valid');
    }

    return true;
  }
}

