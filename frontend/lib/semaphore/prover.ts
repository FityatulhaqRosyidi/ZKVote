
import {
  Identity,
  Group,
  generateProof
} from "@semaphore-protocol/core"

import {
  ElectionContext,
  ballotMessage,
  electionScope
} from "../../../packages/crypto/ballot-format"

import {
  encryptBallot
} from "../encryption/ballot"

import {
  assertGroupRoot,
  getMembership
} from "./group"

export async function createVoteSubmission(
  identity: Identity,
  group: Group,
  officialRoot: string,
  election: ElectionContext,
  candidateId: string,
  electionPublicKey: JsonWebKey
) {
 
  assertGroupRoot(group, officialRoot)
 
  const membership = getMembership(identity, group)

  const ballot = await encryptBallot(
    String(election.electionId),
    candidateId,
    electionPublicKey
  )

  const scope = electionScope(election)

  const message = ballotMessage(ballot)

  const proof = await generateProof(
    identity,
    membership,
    message,
    scope
  )

  return {
    ballot,
    proof
  }
}
