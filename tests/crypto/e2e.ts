
import assert from "node:assert/strict"

import {
  Identity,
  verifyProof
} from "@semaphore-protocol/core"

import {
  createIdentity,
  saveIdentity,
  loadIdentity
} from "../../frontend/lib/semaphore/identity"

import {
  buildElectionGroup
} from "../../frontend/lib/semaphore/group"

import {
  createVoteSubmission
} from "../../frontend/lib/semaphore/prover"

import {
  generateElectionKeyPair,
  decryptBallot,
  MockBallotBox
} from "../../backend/src/tally/tally"

import {
  electionScope,
  publicKeyId
} from "../../packages/crypto/ballot-format"


async function main() {
  console.log("\n=== E-VOTING CRYPTO TEST ===")

  const memory = new Map<string, string>()

  const storage = {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => {
      memory.set(key, value)
    },
    removeItem: (key: string) => {
      memory.delete(key)
    }
  }


  console.log("\n[1] Semaphore identity")

  const alice = createIdentity()
  const commitment = alice.commitment.toString()

  assert.ok(commitment.length > 0)

  const passphrase = "contoh-passphrase-yang-panjang-123"

  await saveIdentity(alice, passphrase, storage)

  const restored = await loadIdentity(
    passphrase,
    storage
  )

  assert.equal(
    restored.commitment.toString(),
    commitment
  )

  await assert.rejects(
    () => loadIdentity("passphrase-salah", storage),
    /Passphrase salah/
  )

  console.log("PASS: identity dapat dipulihkan")
  console.log("PASS: wrong passphrase ditolak")


  console.log("\n[2] Merkle membership")

  const voters = [
    restored,
    new Identity(),
    new Identity(),
    new Identity()
  ]

  const group = buildElectionGroup(
    voters.map((v) => v.commitment.toString())
  )

  const officialRoot = group.root.toString()

  assert.equal(group.size, 4)
  console.log("PASS: Merkle group terbentuk")


  console.log("\n[3] Election scope dan keys")

  const election = {
    electionId: "1",
    chainId: 31337,
    votingContract:
      "0x0000000000000000000000000000000000000001"
  }

  const election2 = {
    ...election,
    electionId: "2"
  }

  assert.notEqual(
    electionScope(election),
    electionScope(election2)
  )

  const { publicKey, privateKey } =
    await generateElectionKeyPair()

  const keyId = publicKeyId(publicKey)

  console.log("PASS: scope antar election berbeda")
  console.log("PASS: RSA encryption keys dibuat")


  console.log("\n[4] Encrypted vote + ZKP")

  const vote1 = await createVoteSubmission(
    restored,
    group,
    officialRoot,
    election,
    "1",
    publicKey
  )

  assert.equal(
    await verifyProof(vote1.proof),
    true
  )

  assert.equal(
    "candidateId" in vote1.ballot,
    false
  )

  const ballotBox = new MockBallotBox(
    election,
    officialRoot,
    keyId
  )

  await ballotBox.submit(vote1)

  assert.equal(ballotBox.getAcceptedCount(), 1)

  console.log("PASS: ZKP valid")
  console.log("PASS: voting pertama diterima")


  console.log("\n[5] Double voting")

  const vote2 = await createVoteSubmission(
    restored,
    group,
    officialRoot,
    election,
    "2",
    publicKey
  )

  assert.equal(
    vote1.proof.nullifier,
    vote2.proof.nullifier
  )

  await assert.rejects(
    () => ballotBox.submit(vote2),
    /Double voting/
  )

  console.log("PASS: double voting ditolak")


  console.log("\n[6] Tampered ciphertext")

  const original = vote1.ballot.ciphertext

  const modified =
    original.slice(0, -1) +
    (original.endsWith("0") ? "1" : "0")

  const tamperedVote = {
    ...vote1,
    ballot: {
      ...vote1.ballot,
      ciphertext: modified
    }
  }

  await assert.rejects(
    () => ballotBox.submit(tamperedVote),
    /Ballot message mismatch/
  )

  await assert.rejects(
    () => decryptBallot(
      tamperedVote.ballot,
      privateKey
    )
  )

  console.log("PASS: ciphertext tampering ditolak")


  console.log("\n[7] Unregistered voter")

  const outsider = new Identity()

  await assert.rejects(
    () => createVoteSubmission(
      outsider,
      group,
      officialRoot,
      election,
      "1",
      publicKey
    ),
    /tidak terdaftar/
  )

  console.log("PASS: non-member ditolak")


  console.log("\n[8] Different election")

  const voteElection2 =
    await createVoteSubmission(
      restored,
      group,
      officialRoot,
      election2,
      "1",
      publicKey
    )

  assert.notEqual(
    vote1.proof.nullifier,
    voteElection2.proof.nullifier
  )

  const secondBallotBox = new MockBallotBox(
    election2,
    officialRoot,
    keyId
  )

  await secondBallotBox.submit(voteElection2)

  console.log(
    "PASS: identity sama bisa voting di election lain"
  )


  console.log("\n[9] Second valid voter")

  const vote3 = await createVoteSubmission(
    voters[1],
    group,
    officialRoot,
    election,
    "2",
    publicKey
  )

  await ballotBox.submit(vote3)

  assert.equal(ballotBox.getAcceptedCount(), 2)

  console.log("PASS: pemilih kedua diterima")


  console.log("\n[10] Decryption + tally")

  await assert.rejects(
    () => ballotBox.tally(privateKey, ["1", "2"]),
    /still open/
  )

  ballotBox.close()

  const tally = await ballotBox.tally(
    privateKey,
    ["1", "2"]
  )

  assert.deepEqual(tally, {
    "1": 1,
    "2": 1
  })

  console.log("Hasil tally:", tally)
  console.log("PASS: tally benar")

  console.log("\n=== ALL TESTS PASSED ===")
}

main().catch((error) => {
  console.error("\nTEST FAILED:", error)
  process.exitCode = 1
})
