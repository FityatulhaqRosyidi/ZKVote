
import {
  mkdir,
  writeFile
} from "node:fs/promises"

import {
  generateElectionKeyPair
} from "../src/tally/tally"

import {
  publicKeyId
} from "../../packages/crypto/ballot-format"

async function main() {
  const electionId = process.argv[2]

  if (!electionId || !/^[1-9]\d*$/.test(electionId)) {
    throw new Error(
      "Usage: tsx backend/scripts/generate-election-keys.ts <electionId>"
    )
  }

  const { publicKey, privateKey } =
    await generateElectionKeyPair()

  const keyId = publicKeyId(publicKey)

  await mkdir("backend/secrets", {
    recursive: true,
    mode: 0o700
  })

  await writeFile(
    `backend/secrets/election-${electionId}-private.jwk`,
    JSON.stringify(privateKey, null, 2),
    { flag: "wx", mode: 0o600 }
  )

  await writeFile(
    `backend/secrets/election-${electionId}-public.jwk`,
    JSON.stringify(
      { keyId, publicKey },
      null,
      2
    ),
    { flag: "wx", mode: 0o600 }
  )

  console.log("Election:", electionId)
  console.log("Key ID:", keyId)
  console.log("RSA keys generated successfully")
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
