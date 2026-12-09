import { ethers } from "ethers";
import { webcrypto } from "node:crypto";

// Mirrors packages/crypto/ballot-format.ts byte-for-byte
export const SNARK_FIELD =
  21888242871839275222246405745257275088696311157297823662689037894645226208583n;

export type ElectionContext = {
  electionId: string | bigint;
  chainId: number | bigint;
  votingContract: string;
};

export type OffchainBallotEnvelope = {
  version: 1;
  electionId: string;
  keyId: string;
  iv: string;
  wrappedKey: string;
  ciphertext: string;
};

export type OnchainBallotEnvelope = {
  version: number;
  keyId: string;
  iv: string;
  wrappedKey: string;
  ciphertext: string;
};

const coder = ethers.AbiCoder.defaultAbiCoder();

export function electionScope(ctx: ElectionContext): bigint {
  const encoded = coder.encode(
    ["string", "uint256", "address", "uint256"],
    [
      "EVOTING_SCOPE_V1",
      ctx.chainId,
      ethers.getAddress(ctx.votingContract),
      ctx.electionId,
    ]
  );
  return BigInt(ethers.keccak256(encoded)) % SNARK_FIELD;
}

export function publicKeyId(publicKey: JsonWebKey): string {
  if (publicKey.kty !== "RSA" || !publicKey.n || !publicKey.e) {
    throw new Error("Invalid RSA public key");
  }
  return ethers.keccak256(ethers.toUtf8Bytes(`${publicKey.n}:${publicKey.e}`));
}

export function ballotAAD(electionId: string, keyId: string): Uint8Array {
  const encoded = coder.encode(
    ["string", "uint256", "bytes32"],
    ["EVOTING_BALLOT_V1", electionId, keyId]
  );
  return ethers.getBytes(ethers.keccak256(encoded));
}

export function ballotMessage(ballot: OffchainBallotEnvelope): bigint {
  if (ballot.version !== 1) {
    throw new Error("Unsupported ballot version");
  }
  const encoded = coder.encode(
    ["uint256", "bytes32", "bytes", "bytes", "bytes"],
    [
      ballot.electionId,
      ballot.keyId,
      ballot.iv,
      ballot.wrappedKey,
      ballot.ciphertext,
    ]
  );
  return BigInt(ethers.keccak256(encoded)) % SNARK_FIELD;
}

export function toOnchainBallot(
  ballot: OffchainBallotEnvelope
): OnchainBallotEnvelope {
  return {
    version: ballot.version,
    keyId: ballot.keyId,
    iv: ballot.iv,
    wrappedKey: ballot.wrappedKey,
    ciphertext: ballot.ciphertext,
  };
}

export async function generateElectionKeyPair() {
  const keyPair = await webcrypto.subtle.generateKey(
    {
      name: "RSA-OAEP",
      modulusLength: 3072,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["wrapKey", "unwrapKey"]
  );
  return {
    publicKey: await webcrypto.subtle.exportKey("jwk", keyPair.publicKey),
    privateKey: await webcrypto.subtle.exportKey("jwk", keyPair.privateKey),
  };
}

export async function encryptBallot(
  electionId: bigint,
  candidateId: string,
  electionPublicKey: JsonWebKey
): Promise<OffchainBallotEnvelope> {
  const keyId = publicKeyId(electionPublicKey);
  const rsaPublicKey = await webcrypto.subtle.importKey(
    "jwk",
    electionPublicKey,
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["wrapKey"]
  );
  const aesKey = await webcrypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt"]
  );
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const wrappedKey = new Uint8Array(
    await webcrypto.subtle.wrapKey("raw", aesKey, rsaPublicKey, "RSA-OAEP")
  );
  const plaintext = new TextEncoder().encode(
    JSON.stringify({ electionId: electionId.toString(), candidateId })
  );
  const ciphertext = new Uint8Array(
    await webcrypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv,
        additionalData: ballotAAD(electionId.toString(), keyId),
      },
      aesKey,
      plaintext
    )
  );
  return {
    version: 1,
    electionId: electionId.toString(),
    keyId,
    iv: ethers.hexlify(iv),
    wrappedKey: ethers.hexlify(wrappedKey),
    ciphertext: ethers.hexlify(ciphertext),
  };
}

export async function decryptBallot(
  ballot: OffchainBallotEnvelope,
  electionPrivateKey: JsonWebKey
): Promise<{ electionId: string; candidateId: string }> {
  const rsaPrivateKey = await webcrypto.subtle.importKey(
    "jwk",
    electionPrivateKey,
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["unwrapKey"]
  );
  const aesKey = await webcrypto.subtle.unwrapKey(
    "raw",
    ethers.getBytes(ballot.wrappedKey),
    rsaPrivateKey,
    "RSA-OAEP",
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"]
  );
  const plaintext = await webcrypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: ethers.getBytes(ballot.iv),
      additionalData: ballotAAD(ballot.electionId, ballot.keyId),
    },
    aesKey,
    ethers.getBytes(ballot.ciphertext)
  );
  return JSON.parse(new TextDecoder().decode(plaintext));
}
