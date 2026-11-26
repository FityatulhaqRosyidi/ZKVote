
import {
  generateProof,
  verifyProof
} from "@semaphore-protocol/core"

import { getBytes } from "ethers"

import {
  BallotEnvelope,
  ElectionContext,
  ballotAAD,
  ballotMessage,
  electionScope,
  publicKeyId
} from "../../../packages/crypto/ballot-format"


type SemaphoreProof =
  Awaited<ReturnType<typeof generateProof>>

export type VoteSubmission = {
  ballot: BallotEnvelope
  proof: SemaphoreProof
}

export async function generateElectionKeyPair() {
  const keyPair = await crypto.subtle.generateKey(
    {
      name: "RSA-OAEP",
      modulusLength: 3072,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256"
    },
    true,
    ["wrapKey", "unwrapKey"]
  )

  return {
    publicKey: await crypto.subtle.exportKey(
      "jwk",
      keyPair.publicKey
    ),
    privateKey: await crypto.subtle.exportKey(
      "jwk",
      keyPair.privateKey
    )
  }
}


export async function decryptBallot(
  ballot: BallotEnvelope,
  electionPrivateKey: JsonWebKey
): Promise<{
  electionId: string
  candidateId: string
}> {
  if (ballot.version !== 1) {
    throw new Error("Unsupported ballot version")
  }

  if (publicKeyId(electionPrivateKey) !== ballot.keyId) {
    throw new Error("Election encryption key mismatch")
  }

  const rsaPrivateKey = await crypto.subtle.importKey(
    "jwk",
    electionPrivateKey,
    {
      name: "RSA-OAEP",
      hash: "SHA-256"
    },
    false,
    ["unwrapKey"]
  )


  const aesKey = await crypto.subtle.unwrapKey(
    "raw",
    getBytes(ballot.wrappedKey) as BufferSource,
    rsaPrivateKey,
    "RSA-OAEP",
    {
      name: "AES-GCM",
      length: 256
    },
    false,
    ["decrypt"]
  )

  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: getBytes(ballot.iv) as BufferSource,
      additionalData: ballotAAD(
        ballot.electionId,
        ballot.keyId
      ) as BufferSource
},
aesKey,
getBytes(ballot.ciphertext) as BufferSource
  )

const decoded = JSON.parse(
  new TextDecoder().decode(plaintext)
)

if (
  typeof decoded.electionId !== "string" ||
  typeof decoded.candidateId !== "string" ||
  decoded.electionId !== ballot.electionId
) {
  throw new Error("Invalid ballot plaintext")
}

return decoded
}

// Mock
export class MockBallotBox {
  private usedNullifiers = new Set<string>()
  private acceptedBallots: VoteSubmission[] = []
  private closed = false

  constructor(
    private readonly election: ElectionContext,
    private readonly officialRoot: string,
    private readonly expectedKeyId: string
  ) { }

  async submit(
    submission: VoteSubmission
  ): Promise<void> {
    if (this.closed) {
      throw new Error("Election already closed")
    }

    const { ballot, proof } = submission

    if (
      ballot.electionId !== String(this.election.electionId)
    ) {
      throw new Error("Wrong election ID")
    }

    if (ballot.keyId !== this.expectedKeyId) {
      throw new Error("Wrong encryption key")
    }

    if (
      String(proof.merkleTreeRoot) !== this.officialRoot
    ) {
      throw new Error("Invalid Merkle root")
    }

    if (
      String(proof.scope) !==
      String(electionScope(this.election))
    ) {
      throw new Error("Invalid election scope")
    }

    if (
      String(proof.message) !==
      String(ballotMessage(ballot))
    ) {
      throw new Error("Ballot message mismatch")
    }

    const isValid = await verifyProof(proof)

    if (!isValid) {
      throw new Error("Invalid ZK proof")
    }

    const nullifier = String(proof.nullifier)

    if (this.usedNullifiers.has(nullifier)) {
      throw new Error("Double voting detected")
    }

    this.usedNullifiers.add(nullifier)
    this.acceptedBallots.push(submission)
  }

  close(): void {
    this.closed = true
  }

  getAcceptedCount(): number {
    return this.acceptedBallots.length
  }

  async tally(
    electionPrivateKey: JsonWebKey,
    candidateIds: string[]
  ): Promise<Record<string, number>> {
    if (!this.closed) {
      throw new Error("Election is still open")
    }

    const counts: Record<string, number> =
      Object.fromEntries(
        candidateIds.map((id) => [id, 0])
      )

    const allowedCandidates = new Set(candidateIds)

    for (const submission of this.acceptedBallots) {
      const decrypted = await decryptBallot(
        submission.ballot,
        electionPrivateKey
      )

      if (
        decrypted.electionId !==
        String(this.election.electionId)
      ) {
        throw new Error("Wrong decrypted election")
      }

      if (!allowedCandidates.has(decrypted.candidateId)) {
        throw new Error("Invalid candidate in ballot")
      }

      counts[decrypted.candidateId] += 1
    }

    return counts
  }
}
