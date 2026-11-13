import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { Observable, tap } from 'rxjs';

/**
 * Interceptor pelindung privasi pemilih (Zero-Linkability — Bagian 6.3 BACKEND_PLAN.md).
 * Menghapus header pelacak IP (`x-forwarded-for`, `x-real-ip`) dan kredensial
 * pada endpoint anonim `/api/relayer/vote` serta memastikan tidak ada alamat IP
 * yang dicatat pada log aplikasi.
 */
@Injectable()
export class PrivacyLoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('AnonymousRelayer');

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<{
      method?: string;
      url?: string;
      headers?: Record<string, unknown>;
    }>();

    if (request?.headers) {
      delete request.headers['x-forwarded-for'];
      delete request.headers['x-real-ip'];
      delete request.headers['cf-connecting-ip'];
      delete request.headers['authorization'];
      delete request.headers['cookie'];
    }

    const startTime = Date.now();
    const method = request?.method ?? 'POST';
    const url = request?.url ?? '/api/relayer/vote';

    return next.handle().pipe(
      tap({
        next: () => {
          const durationMs = Date.now() - startTime;
          this.logger.log(`${method} ${url} -COMPLETED in ${durationMs}ms [IP-REDACTED]`);
        },
        error: () => {
          const durationMs = Date.now() - startTime;
          this.logger.warn(`${method} ${url} - FAILED in ${durationMs}ms [IP-REDACTED]`);
        },
      }),
    );
  }
}

