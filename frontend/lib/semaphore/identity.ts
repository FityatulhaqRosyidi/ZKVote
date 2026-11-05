

import { Identity } from "@semaphore-protocol/core"
import { getBytes, hexlify } from "ethers"

const STORAGE_KEY = "evoting:semaphore-identity:v1"
const ITERATIONS = 310_000

type StorageLike = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
>

function getStorage(storage?: StorageLike): StorageLike {
  if (storage) return storage

  if (typeof window === "undefined") {
    throw new Error("Browser storage unavailable")
  }

  return window.localStorage
}

async function deriveKey(
  passphrase: string,
  salt: Uint8Array
): Promise<CryptoKey> {
  const passwordKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"]
  )

  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: new Uint8Array(salt),
      iterations: ITERATIONS,
      hash: "SHA-256"
    },
    passwordKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  )
}

export function createIdentity(): Identity {
  return new Identity()
}

export function getCommitment(
  identity: Identity
): string {
  return identity.commitment.toString()
}

export async function saveIdentity(
  identity: Identity,
  passphrase: string,
  storage?: StorageLike
): Promise<void> {
  if (passphrase.length < 12) {
    throw new Error("Passphrase minimal 12 karakter")
  }

  const salt = crypto.getRandomValues(
    new Uint8Array(16)
  )
  const iv = crypto.getRandomValues(
    new Uint8Array(12)
  )

  const key = await deriveKey(passphrase, salt)

  const plaintext = new TextEncoder().encode(
    identity.export()
  )

  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: new TextEncoder().encode(STORAGE_KEY)
    },
    key,
    plaintext
  )

  const encryptedRecord = {
    version: 1,
    salt: hexlify(salt),
    iv: hexlify(iv),
    ciphertext: hexlify(new Uint8Array(ciphertext))
  }

  getStorage(storage).setItem(
    STORAGE_KEY,
    JSON.stringify(encryptedRecord)
  )
}

export async function loadIdentity(
  passphrase: string,
  storage?: StorageLike
): Promise<Identity> {
  const raw = getStorage(storage).getItem(STORAGE_KEY)

  if (!raw) {
    throw new Error("Identity belum tersimpan")
  }

  const record = JSON.parse(raw)

  if (record.version !== 1) {
    throw new Error("Versi identity tidak didukung")
  }

  const key = await deriveKey(
    passphrase,
    getBytes(record.salt)
  )

  try {
    const plaintext = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: getBytes(record.iv),
        additionalData: new TextEncoder().encode(
          STORAGE_KEY
        )
      },
      key,
      getBytes(record.ciphertext)
    )

    const exportedSecret = new TextDecoder().decode(
      plaintext
    )

    return Identity.import(exportedSecret)
  } catch {
    throw new Error(
      "Passphrase salah atau data identity rusak"
    )
  }
}

export function deleteLocalIdentity(
  storage?: StorageLike
): void {
  getStorage(storage).removeItem(STORAGE_KEY)
}
