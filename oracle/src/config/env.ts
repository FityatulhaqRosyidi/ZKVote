import { config as loadDotenv } from 'dotenv';
import { getAddress, isAddress } from 'ethers';
import { z } from 'zod';

loadDotenv();

const DEFAULT_ORACLE_PRIVATE_KEY =
  '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a';
const DEFAULT_REGISTRY_SIGNER_ADDRESS =
  '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const DEFAULT_ORACLE_API_KEY = 'zkvote-oracle-secret-key';
const PLACEHOLDER_ELECTION_MANAGER =
  '0x0000000000000000000000000000000000000001';
const PLACEHOLDER_SEMAPHORE =
  '0x0000000000000000000000000000000000000004';

const hexPrivateKeyRegex = /^0x[0-9a-fA-F]{64}$/;

const ethereumAddressSchema = z
  .string()
  .trim()
  .refine((val) => isAddress(val), {
    message: 'Format alamat Ethereum tidak valid (harus 0x + 40 karakter hex)',
  })
  .transform((val) => getAddress(val));

const booleanEnvSchema = z
  .union([z.boolean(), z.string()])
  .optional()
  .transform((val) => {
    if (typeof val === 'boolean') return val;
    if (typeof val === 'string') {
      const normalized = val.trim().toLowerCase();
      return normalized === 'true' || normalized === '1' || normalized === 'yes';
    }
    return false;
  });

const electionIdsEnvSchema = z
  .union([z.string(), z.array(z.number().int().positive())])
  .optional()
  .transform((val) => {
    if (Array.isArray(val)) {
      return val.length > 0 ? val : [1];
    }
    if (!val || !val.trim()) {
      return [1];
    }
    const parsed = val
      .split(',')
      .map((part) => Number(part.trim()))
      .filter((num) => Number.isInteger(num) && num > 0);
    if (parsed.length === 0) {
      throw new Error(
        'ELECTION_IDS harus berisi daftar bilangan bulat positif dipisahkan koma (contoh: 1,2)',
      );
    }
    return Array.from(new Set(parsed));
  });

export const oracleEnvSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  BESU_RPC_URL: z
    .string()
    .trim()
    .url('BESU_RPC_URL harus berupa URL HTTP/HTTPS yang valid')
    .default('http://127.0.0.1:8545'),
  CHAIN_ID: z.coerce
    .number()
    .int()
    .positive('CHAIN_ID harus berupa bilangan bulat positif')
    .default(20261112),
  ORACLE_PRIVATE_KEY: z
    .string()
    .trim()
    .regex(
      hexPrivateKeyRegex,
      'ORACLE_PRIVATE_KEY harus berupa private key hex 32-byte (0x + 64 hex chars)',
    )
    .default(DEFAULT_ORACLE_PRIVATE_KEY),
  ELECTION_MANAGER_ADDRESS: ethereumAddressSchema.default(
    '0x0000000000000000000000000000000000000001',
  ),
  SEMAPHORE_CONTRACT_ADDRESS: ethereumAddressSchema.default(
    '0x0000000000000000000000000000000000000004',
  ),
  BACKEND_REGISTRY_URL: z
    .string()
    .trim()
    .url('BACKEND_REGISTRY_URL harus berupa URL HTTP/HTTPS yang valid')
    .default('http://127.0.0.1:3001/api/registry'),
  ORACLE_API_KEY: z
    .string()
    .trim()
    .min(8, 'ORACLE_API_KEY minimal 8 karakter')
    .default('zkvote-oracle-secret-key'),
  REGISTRY_SIGNER_ADDRESS: ethereumAddressSchema.default(
    DEFAULT_REGISTRY_SIGNER_ADDRESS,
  ),
  EXTERNAL_REGISTRY_URL: z
    .string()
    .trim()
    .url('EXTERNAL_REGISTRY_URL harus berupa URL HTTP/HTTPS yang valid')
    .default('http://127.0.0.1:3002'),
  EXTERNAL_REGISTRY_API_KEY: z.string().trim().optional(),
  REQUIRE_EXTERNAL_ELIGIBILITY: booleanEnvSchema.default(false),
  ORACLE_HEALTH_PORT: z.coerce
    .number()
    .int()
    .min(0)
    .max(65535)
    .default(3003),
  ELECTION_IDS: electionIdsEnvSchema.default([1]),
  AUTO_DISCOVER_ELECTIONS: booleanEnvSchema.default(true),
  SYNC_MERKLE_ROOT_ON_CHAIN: booleanEnvSchema.default(false),
  ORACLE_STATE_FILE_PATH: z
    .string()
    .trim()
    .min(1, 'ORACLE_STATE_FILE_PATH tidak boleh kosong')
    .default('./data/oracle-state.json'),
  POLL_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(500, 'POLL_INTERVAL_MS minimal 500 ms')
    .default(5000),
  BATCH_SIZE: z.coerce
    .number()
    .int()
    .min(1, 'BATCH_SIZE minimal 1')
    .max(500, 'BATCH_SIZE maksimal 500')
    .default(20),
  SNAPSHOT_MAX_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(10, 'SNAPSHOT_MAX_TTL_SECONDS minimal 10 detik')
    .max(86400, 'SNAPSHOT_MAX_TTL_SECONDS maksimal 86400 detik')
    .default(300),
});

export type OracleEnv = z.infer<typeof oracleEnvSchema>;

/**
 * Memvalidasi variabel environment Eligibility Oracle saat startup.
 * Melempar Error dengan rincian field apabila konfigurasi tidak valid.
 */
export function loadOracleEnv(
  rawEnv: Record<string, string | undefined> = process.env,
): OracleEnv {
  const parsed = oracleEnvSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Konfigurasi environment Oracle tidak valid: ${details}`);
  }

  const data = parsed.data;
  if (data.NODE_ENV === 'production') {
    const prodErrors: string[] = [];
    if (
      !rawEnv.ORACLE_PRIVATE_KEY ||
      data.ORACLE_PRIVATE_KEY.toLowerCase() ===
        DEFAULT_ORACLE_PRIVATE_KEY.toLowerCase()
    ) {
      prodErrors.push(
        'ORACLE_PRIVATE_KEY wajib diisi dan dilarang menggunakan kunci default development pada mode production',
      );
    }
    if (
      !rawEnv.ORACLE_API_KEY ||
      data.ORACLE_API_KEY === DEFAULT_ORACLE_API_KEY ||
      data.ORACLE_API_KEY.length < 16
    ) {
      prodErrors.push(
        'ORACLE_API_KEY wajib diisi (minimal 16 karakter) dan bukan nilai default pada mode production',
      );
    }
    if (
      !rawEnv.REGISTRY_SIGNER_ADDRESS ||
      data.REGISTRY_SIGNER_ADDRESS.toLowerCase() ===
        DEFAULT_REGISTRY_SIGNER_ADDRESS.toLowerCase()
    ) {
      prodErrors.push(
        'REGISTRY_SIGNER_ADDRESS wajib diisi dan bukan alamat default development pada mode production',
      );
    }
    if (
      data.ELECTION_MANAGER_ADDRESS.toLowerCase() ===
        PLACEHOLDER_ELECTION_MANAGER.toLowerCase() ||
      data.SEMAPHORE_CONTRACT_ADDRESS.toLowerCase() ===
        PLACEHOLDER_SEMAPHORE.toLowerCase()
    ) {
      prodErrors.push(
        'Alamat kontrak ELECTION_MANAGER_ADDRESS / SEMAPHORE_CONTRACT_ADDRESS tidak boleh menggunakan placeholder pada mode production',
      );
    }

    if (prodErrors.length > 0) {
      throw new Error(`[OP-01 Security] ${prodErrors.join('; ')}`);
    }
  }

  return data;
}

export const env: OracleEnv = loadOracleEnv();

