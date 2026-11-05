import {
  Group,
  Identity
} from "@semaphore-protocol/core"

export function buildElectionGroup(
  commitments: string[]
): Group {

// 
//   if (commitments.length < 3) {
//     throw new Error(
//       "memerlukan minimal 3 pemilih"
//     )
//   }

  const unique = new Set(commitments)

  if (unique.size !== commitments.length) {
    throw new Error("Duplicate commitment ditemukan")
  }

  return new Group(
    commitments.map((value) => BigInt(value))
  )
}

export function getMembership(
  identity: Identity,
  group: Group
) {
  const index = group.indexOf(identity.commitment)

  if (index === -1) {
    throw new Error(
      "Identity tidak terdaftar pada election"
    )
  }

  return group.generateMerkleProof(index)
}

export function assertGroupRoot(
  group: Group,
  officialRoot: string
): void {
  if (group.root.toString() !== officialRoot) {
    throw new Error(
      "Merkle root berbeda dari root resmi blockchain"
    )
  }
}
