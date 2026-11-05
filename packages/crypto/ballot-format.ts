
import {
  AbiCoder,
  getAddress,
  getBytes,
  keccak256,
  toUtf8Bytes
} from "ethers"

export const SNARK_FIELD =
  21888242871839275222246405745257275088696311157297823662689037894645226208583n

export type ElectionContext = {
  electionId: string | bigint
  chainId: number | bigint
  votingContract: string
}

export type BallotEnvelope = {
  version: 1
  electionId: string
  keyId: string
  iv: string
  wrappedKey: string
  ciphertext: string
}

const coder = AbiCoder.defaultAbiCoder()

export function electionScope(
  ctx: ElectionContext
): bigint {
  const encoded = coder.encode(
    ["string", "uint256", "address", "uint256"],
    [
      "EVOTING_SCOPE_V1",
      ctx.chainId,
      getAddress(ctx.votingContract),
      ctx.electionId
    ]
  )

  return BigInt(keccak256(encoded)) % SNARK_FIELD
}

export function publicKeyId(
  publicKey: JsonWebKey
): string {
  if (
    publicKey.kty !== "RSA" ||
    !publicKey.n ||
    !publicKey.e
  ) {
    throw new Error("Invalid RSA public key")
  }

  return keccak256(
    toUtf8Bytes(
      `${publicKey.n}:${publicKey.e}`
    )
  )
}

// Additional authenticated data untuk AES-GCM
export function ballotAAD(
  electionId: string,
  keyId: string
): Uint8Array {
  const encoded = coder.encode(
    ["string", "uint256", "bytes32"],
    ["EVOTING_BALLOT_V1", electionId, keyId]
  )

  return getBytes(keccak256(encoded))
}

export function ballotMessage(
  ballot: BallotEnvelope
): bigint {
  if (ballot.version !== 1) {
    throw new Error("Unsupported ballot version")
  }

  const encoded = coder.encode(
    [
      "uint256",
      "bytes32",
      "bytes",
      "bytes",
      "bytes"
    ],
    [
      ballot.electionId,
      ballot.keyId,
      ballot.iv,
      ballot.wrappedKey,
      ballot.ciphertext
    ]
  )

  return BigInt(keccak256(encoded)) % SNARK_FIELD
}
