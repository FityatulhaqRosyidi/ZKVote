# ZKVote — Security, Hardening & Operations Guide

## 1. Production Configuration Hardening (OP-01)
Pada `NODE_ENV=production`:
- **Backend (`backend/src/common/config/security-config.util.ts`, `main.ts`):**
  - Menolak nilai kosong, pendek, atau default development untuk `JWT_SECRET`, `ADMIN_API_KEY`, `ORACLE_API_KEY`, `REGISTRY_SIGNING_KEY`, dan `RELAYER_PRIVATE_KEY`.
  - Menolak `CORS_ORIGIN` kosong atau wildcard `*`.
  - Menolak injeksi `dto.ballots` dan opsi `skipOnChainPublish` pada `TallyService.executeTally()`.
- **Oracle (`oracle/src/config/env.ts`):**
  - Menolak default `ORACLE_PRIVATE_KEY`, `ORACLE_API_KEY`, `REGISTRY_SIGNER_ADDRESS`, serta alamat kontrak placeholder (`0x000...001`, `0x000...004`).
- **Registry Mock (`registry-mock/src/server.ts`):**
  - Dilarang berjalan pada `NODE_ENV=production` kecuali `ALLOW_REGISTRY_MOCK_IN_PROD=true`.
  - Mendukung proteksi `x-api-key` via `EXTERNAL_REGISTRY_API_KEY`.

## 2. Trust Model Callback Oracle (OR-05)
- Endpoint `POST /api/registry/oracle/confirm` dilindungi oleh `OracleApiKeyGuard`.
- Setiap payload divalidasi terhadap fase pemilihan (`REGISTRATION`/`DRAFT`), eksistensi `snapshotVersion`, keunikan `identityCommitment` & `leafIndex`, format `txHash`, dan replay idempoten (overwrite konflik ditolak dengan `409 Conflict`).
- Pada `NODE_ENV=production` atau saat `VERIFY_ORACLE_TX_RECEIPT=true`, backend memverifikasi receipt transaksi on-chain (`receipt.status === 'success'`) sebelum mengubah status ke `REGISTERED`.

## 3. Privasi & Observability (OP-03)
- `PrivacyLoggingInterceptor` pada endpoint relayer menghapus header `x-forwarded-for`, `x-real-ip`, `cf-connecting-ip`, `authorization`, dan `cookie`, serta mencatat `[IP-REDACTED]`.
- Endpoint metrik backend (`/api/metrics`) dan oracle (`/metrics`) hanya mengembalikan agregat numerik (RPC, quorum QBFT, backlog relayer, progres sync) tanpa menyertakan identitas pemilih maupun tautan ke ballot.

## 4. Backup & Recovery
- **PostgreSQL:** Lakukan `pg_dump` berkala sebelum dan sesudah fase registrasi/tally.
- **Oracle State (`ORACLE_STATE_FILE_PATH`):** Simpan di volume persisten; saat restart, `flushPendingConfirmations()` akan memulihkan callback tertunda secara idempoten.
- **Kunci Pemilihan (`backend/secrets/election-<id>-private.jwk`):** Simpan terenkripsi dengan akses terbatas; jangan pernah menyertakan file ini di repository Git.
