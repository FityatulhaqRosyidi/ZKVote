
import assert from "node:assert/strict"
import {
  Identity,
  Group,
  generateProof,
  verifyProof
} from "@semaphore-protocol/core"

// =========================================
// 1. REGISTRASI PEMILIH
// =========================================

// Membuat 4 identitas pemilih
const voters = Array.from(
  { length: 4 },
  () => new Identity()
)

// Membuat grup Semaphore dari identity commitment
const group = new Group(
  voters.map((voter) => voter.commitment)
)

// ID pemilihan
const electionId = 2026001n

// Simulasi penyimpanan nullifier di blockchain
const usedNullifiers = new Set()

console.log("Jumlah pemilih:", voters.length)
console.log("Merkle root:", group.root.toString())
console.log("Election ID:", electionId.toString())

// =========================================
// 2. VERIFIKASI VOTING
// =========================================

async function submitVote(proof) {

  // Pastikan Merkle root sesuai grup resmi
  if (
    String(proof.merkleTreeRoot) !== String(group.root)
  ) {
    return {
      accepted: false,
      reason: "Merkle root bukan milik grup resmi"
    }
  }

  // Pastikan scope sesuai ID pemilihan
  if (String(proof.scope) !== String(electionId)) {
    return {
      accepted: false,
      reason: "Scope pemilihan salah"
    }
  }

  // Validasi pilihan kandidat
  if (!["1", "2"].includes(String(proof.message))) {
    return {
      accepted: false,
      reason: "Pilihan kandidat tidak dikenal"
    }
  }

  // Verifikasi ZKP secara kriptografis
  const isValid = await verifyProof(proof)

  if (!isValid) {
    return {
      accepted: false,
      reason: "ZK proof tidak valid"
    }
  }

  // Periksa apakah nullifier sudah digunakan
  const nullifier = String(proof.nullifier)

  if (usedNullifiers.has(nullifier)) {
    return {
      accepted: false,
      reason: "Double voting terdeteksi"
    }
  }

  // Catat nullifier
  usedNullifiers.add(nullifier)

  return {
    accepted: true,
    reason: "Vote diterima"
  }
}

// =========================================
// 3. TEST: VOTING PERTAMA
// =========================================

console.log("\n[TEST 1] Voting pertama")

// Pemilih pertama memilih kandidat 1
const proof1 = await generateProof(
  voters[0],
  group,
  1n,
  electionId
)

// Pastikan ZKP valid
assert.equal(await verifyProof(proof1), true)

// Kirim voting
const result1 = await submitVote(proof1)

assert.equal(result1.accepted, true)

console.log(result1)
console.log("Nullifier:", proof1.nullifier)

// =========================================
// 4. TEST: DOUBLE VOTING
// =========================================

console.log("\n[TEST 2] Double voting")

// Pemilih yang sama mencoba memilih kandidat 2
const proof2 = await generateProof(
  voters[0],
  group,
  2n,
  electionId
)

// Proof kedua tetap valid secara kriptografis
assert.equal(await verifyProof(proof2), true)

// Nullifier harus identik untuk identity dan scope sama
assert.equal(
  String(proof1.nullifier),
  String(proof2.nullifier)
)

// Tetapi voting harus ditolak
const result2 = await submitVote(proof2)

assert.equal(result2.accepted, false)

console.log(result2)
console.log(
  "Nullifier sama:",
  String(proof1.nullifier) === String(proof2.nullifier)
)

// =========================================
// 5. TEST: INVALID MERKLE ROOT
// =========================================

console.log("\n[TEST 3] Invalid Merkle root")

const result3 = await submitVote({
  ...proof1,
  merkleTreeRoot: "0"
})

assert.equal(result3.accepted, false)

console.log(result3)

// =========================================
// 6. TEST: INVALID SCOPE
// =========================================

console.log("\n[TEST 4] Invalid scope")

const result4 = await submitVote({
  ...proof1,
  scope: String(electionId + 1n)
})

assert.equal(result4.accepted, false)

console.log(result4)

// =========================================
// 7. HASIL AKHIR
// =========================================

console.log("\nSEMUA PENGUJIAN LULUS!")
