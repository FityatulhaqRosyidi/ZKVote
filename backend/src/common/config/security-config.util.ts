import { ConfigService } from '@nestjs/config';

export const DEV_DEFAULT_SECRETS = {
  JWT_SECRET: 'zkvote-dev-jwt-secret-change-in-production',
  ADMIN_API_KEY: 'zkvote-admin-secret-key',
  ORACLE_API_KEY: 'zkvote-oracle-secret-key',
  REGISTRY_SIGNING_KEY:
    '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  RELAYER_PRIVATE_KEY:
    '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
} as const;

export function isProductionEnv(configService?: ConfigService): boolean {
  const nodeEnv =
    configService?.get<string>('NODE_ENV') ??
    process.env.NODE_ENV ??
    'development';
  return nodeEnv.trim().toLowerCase() === 'production';
}

/**
 * Mengambil nilai secret dari ConfigService.
 * Pada mode production (OP-01), fungsi ini menolak nilai kosong, nilai yang terlalu pendek,
 * atau penggunaan kunci default development (Hardhat / placeholder).
 */
export function resolveRequiredSecret(
  configService: ConfigService | undefined,
  envKey: keyof typeof DEV_DEFAULT_SECRETS,
  options: { minLength?: number } = {},
): string {
  const raw =
    configService?.get<string>(envKey)?.trim() ??
    process.env[envKey]?.trim();
  const devDefault = DEV_DEFAULT_SECRETS[envKey];
  const isProd = isProductionEnv(configService);
  const minLength = options.minLength ?? 16;

  if (isProd) {
    if (!raw) {
      throw new Error(
        `[OP-01 Security] Variabel environment ${envKey} wajib dikonfigurasi pada mode production`,
      );
    }
    if (raw.toLowerCase() === devDefault.toLowerCase()) {
      throw new Error(
        `[OP-01 Security] Dilarang menggunakan development fallback secret untuk ${envKey} pada mode production`,
      );
    }
    if (raw.length < minLength) {
      throw new Error(
        `[OP-01 Security] Secret ${envKey} terlalu pendek untuk mode production (minimal ${minLength} karakter)`,
      );
    }
    return raw;
  }

  return raw || devDefault;
}
