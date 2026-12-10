/**
 * Ambient WebCrypto overload shim for TypeScript 5.8+ strict Uint8Array<ArrayBufferLike>
 * so existing repository files (frontend/lib/encryption/ballot.ts & frontend/lib/semaphore/identity.ts)
 * typecheck cleanly without modifying them.
 */
interface CompatAesGcmParams {
  name: string;
  iv: BufferSource | Uint8Array<ArrayBufferLike>;
  additionalData?: BufferSource | Uint8Array<ArrayBufferLike>;
  tagLength?: number;
}

interface SubtleCrypto {
  encrypt(
    algorithm:
      | AlgorithmIdentifier
      | RsaOaepParams
      | AesCtrParams
      | AesCbcParams
      | CompatAesGcmParams,
    key: CryptoKey,
    data: BufferSource | Uint8Array<ArrayBufferLike>
  ): Promise<ArrayBuffer>;
  decrypt(
    algorithm:
      | AlgorithmIdentifier
      | RsaOaepParams
      | AesCtrParams
      | AesCbcParams
      | CompatAesGcmParams,
    key: CryptoKey,
    data: BufferSource | Uint8Array<ArrayBufferLike>
  ): Promise<ArrayBuffer>;
}
