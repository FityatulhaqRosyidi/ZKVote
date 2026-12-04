# ZKVote — Backend, Oracle & Registry Mock API

Base URL Backend default: `http://localhost:3001/api` (Swagger UI: `/api/docs`).

## Backend Endpoints
| Modul | Endpoint | Auth | Deskripsi |
|---|---|---|---|
| Health | `GET /api/health` | Publik | Status koneksi PostgreSQL & modulus SNARK |
| Metrics | `GET /api/metrics` | Admin (`x-admin-api-key`) | Metrik RPC, quorum QBFT, backlog relayer, dan progres oracle |
| Auth | `POST /api/auth/login` | Publik | Autentikasi pemilih, mengembalikan JWT |
| Election | `GET /api/elections` | Publik | Daftar pemilihan, kandidat, dan jumlah pemilih terdaftar |
| Election | `GET /api/elections/:id/config` | Publik | Konfigurasi voting (publicKey, keyId, scope, frozenMerkleRoot, groupMembers) |
| Election | `POST /api/elections/:id/sync` | Admin (`x-admin-api-key`) | Sinkronisasi state pemilihan dengan `ElectionManager` |
| Registry | `POST /api/registry/register` | Voter JWT | Pendaftaran `identityCommitment` pemilih |
| Registry | `GET /api/registry/status/:electionId` | Voter JWT | Status registrasi pemilih (`PENDING_APPROVAL` / `REGISTERED`) |
| Registry | `GET /api/registry/oracle/snapshot/:electionId` | Oracle (`x-oracle-api-key`) | Mengambil `SignedEligibilitySnapshot` bertanda tangan |
| Registry | `POST /api/registry/oracle/confirm` | Oracle (`x-oracle-api-key`) | Callback konfirmasi `txHash` & `leafIndex` on-chain |
| Relayer | `POST /api/relayer/vote` | Anonim (tanpa auth) | Kirim encrypted ballot + ZKP Semaphore (`PrivacyLoggingInterceptor` aktif) |
| Tally | `POST /api/tally/:electionId/execute` | Admin (`x-admin-api-key`) | Eksekusi tally (`fromBlock`, `toBlock` opsional) & publikasi ke `ResultsRegistry` |
| Tally | `GET /api/tally/:electionId/status` | Publik | Status dan ringkasan `AuditBundle` |
| Audit | `GET /api/audit/:electionId/package` | Publik | Paket audit lengkap & verifikasi ulang `auditBundleHash` |
| Audit | `GET /api/audit/:electionId/receipt/:query` | Publik | Verifikasi resi suara berdasarkan `nullifier` atau `txHash` |

## Oracle Health & Metrics (`ORACLE_HEALTH_PORT`, default `3003`)
- `GET /health` — Status layanan oracle dan jumlah pemilihan aktif.
- `GET /metrics` — Versi snapshot terakhir, jumlah komitmen terdaftar, dan antrean callback tertunda per pemilihan.

## External Registry Mock (`PORT`, default `3002`)
- `GET /health` — Status dan digest DPT simulasi.
- `GET /api/dpt/voters` — Daftar DPT simulasi (membutuhkan `x-api-key` jika `EXTERNAL_REGISTRY_API_KEY` diset).
- `POST /api/dpt/verify-eligibility` — Verifikasi kelayakan pemilih berdasarkan `externalId` & `electionId`.
