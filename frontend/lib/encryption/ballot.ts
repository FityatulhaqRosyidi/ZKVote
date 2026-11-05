


import { hexlify } from "ethers"

import {
  BallotEnvelope,
  ballotAAD,
  publicKeyId
} from "../../../packages/crypto/ballot-format"

export async function encryptBallot(
  electionId: string,
  candidateId: string,
  electionPublicKey: JsonWebKey
): Promise<BallotEnvelope> {
  const keyId = publicKeyId(electionPublicKey)

  const rsaPublicKey = await crypto.subtle.importKey(
    "jwk",
    electionPublicKey,
    {
      name: "RSA-OAEP",
      hash: "SHA-256"
    },
    false,
    ["wrapKey"]
  )

  const aesKey = await crypto.subtle.generateKey(
    {
      name: "AES-GCM",
      length: 256
    },
    true,
    ["encrypt", "decrypt"]
  )

  const iv = crypto.getRandomValues(
    new Uint8Array(12)
  )

  const plaintext = JSON.stringify({
    electionId,
    candidateId
  })

  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: ballotAAD(electionId, keyId)
    },
    aesKey,
    new TextEncoder().encode(plaintext)
  )

  const wrappedKey = await crypto.subtle.wrapKey(
    "raw",
    aesKey,
    rsaPublicKey,
    "RSA-OAEP"
  )

  return {
    version: 1,
    electionId,
    keyId,
    iv: hexlify(iv),
    wrappedKey: hexlify(new Uint8Array(wrappedKey)),
    ciphertext: hexlify(new Uint8Array(ciphertext))
  }
}
