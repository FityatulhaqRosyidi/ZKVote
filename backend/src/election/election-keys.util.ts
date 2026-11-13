import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { generateElectionKeyPair } from '../tally/tally';
import { publicKeyId } from '../../../packages/crypto/ballot-format';

export interface ElectionPublicKeyArtifact {
  keyId: string;
  publicKey: JsonWebKey;
}

export function resolveSecretsDir(customDir?: string): string {
  if (customDir) {
    return resolve(customDir);
  }
  // Mendukung eksekusi baik dari root repo maupun dari direktori backend/
  const cwd = process.cwd();
  if (existsSync(join(cwd, 'backend', 'prisma', 'schema.prisma'))) {
    return join(cwd, 'backend', 'secrets');
  }
  return join(cwd, 'secrets');
}

export async function ensureElectionKeyPair(
  electionId: number | string,
  options?: { secretsDir?: string; overwrite?: boolean },
): Promise<ElectionPublicKeyArtifact> {
  const idStr = String(electionId);
  if (!/^[1-9]\d*$/.test(idStr)) {
    throw new Error(`Invalid electionId: ${idStr}`);
  }

  const secretsDir = resolveSecretsDir(options?.secretsDir);
  const privateKeyPath = join(secretsDir, `election-${idStr}-private.jwk`);
  const publicKeyPath = join(secretsDir, `election-${idStr}-public.jwk`);

  await mkdir(secretsDir, { recursive: true, mode: 0o700 });

  if (
    !options?.overwrite &&
    existsSync(privateKeyPath) &&
    existsSync(publicKeyPath)
  ) {
    const raw = await readFile(publicKeyPath, 'utf-8');
    const parsed = JSON.parse(raw) as ElectionPublicKeyArtifact;
    const computedKeyId = publicKeyId(parsed.publicKey);
    return {
      keyId: computedKeyId,
      publicKey: parsed.publicKey,
    };
  }

  const { publicKey, privateKey } = await generateElectionKeyPair();
  const keyId = publicKeyId(publicKey);

  const writeFlag = options?.overwrite ? 'w' : 'wx';

  await writeFile(privateKeyPath, JSON.stringify(privateKey, null, 2), {
    flag: writeFlag,
    mode: 0o600,
  });

  await writeFile(
    publicKeyPath,
    JSON.stringify({ keyId, publicKey }, null, 2),
    {
      flag: writeFlag,
      mode: 0o600,
    },
  );

  return { keyId, publicKey };
}

export async function loadElectionPrivateKey(
  electionId: number | string,
  secretsDir?: string,
): Promise<JsonWebKey> {
  const dir = resolveSecretsDir(secretsDir);
  const privateKeyPath = join(dir, `election-${electionId}-private.jwk`);
  const raw = await readFile(privateKeyPath, 'utf-8');
  return JSON.parse(raw) as JsonWebKey;
}

