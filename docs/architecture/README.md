# ZKVote — Architecture Overview (Backend, Oracle & Registry Mock)

## Komponen Backend & Integrasi
1. **Backend NestJS (`backend/`)**
   - **Auth (`src/auth/`):** Login pemilih berbasis JWT (`VoterAuthGuard`).
   - **Voter Registry (`src/registry/`):** Registrasi `identityCommitment`, validasi batas medan SNARK, pembuatan `SignedEligibilitySnapshot` (termasuk `externalId` pemilih untuk verifikasi silang DPT eksternal), serta callback konfirmasi on-chain (`confirmOnChainRegistrations`) dengan validasi snapshot & opsional verifikasi receipt on-chain.
   - **Election (`src/election/`):** Sinkronisasi metadata pemilihan dengan `ElectionManager.sol`, manajemen kunci enkripsi pemilihan (`backend/secrets/`), pencegahan transisi status mundur, dan penguncian metadata kritis selama/setelah fase `VOTING`.
   - **Anonymous Relayer (`src/relayer/`):** Pre-validation ZKP Semaphore, pengecekan nullifier DB + on-chain, antrean mutex nonce, penanganan timeout receipt (`SUBMITTED` vs `REVERTED`), dan rekonsiliasi transaksi tertunda (`reconcilePendingTransactions`).
   - **Tally & Audit (`src/tally/`, `src/audit/`):** Pengumpulan event `VoteCast` dengan dukungan rentang blok (`fromBlock`/`toBlock`), dekripsi ballot RSA-OAEP + AES-GCM, publikasi ke `ResultsRegistry.sol` secara idempoten, serta verifikasi resi suara yang membedakan log lokal, receipt on-chain, event `VoteCast`, dan inklusi dalam tally.
   - **Observability (`src/app.service.ts`):** Healthcheck DB dan metrik RPC/QBFT quorum, backlog relayer, serta progres sinkronisasi oracle tanpa mengekspos identitas pemilih.

2. **Eligibility Oracle (`oracle/`)**
   - Polling periodik (`EligibilitySyncWorker`) dengan discovery pemilihan aktif dinamis (`AUTO_DISCOVER_ELECTIONS`).
   - Verifikasi tanda tangan ECDSA snapshot, expiry, anti-replay version, dan verifikasi silang ke DPT eksternal (`ExternalEligibilitySourceClient`).
   - Penambahan anggota ke Semaphore Group, rekonsiliasi Merkle root (`MerkleRootReconciler`), sinkronisasi root ke `ElectionManager.setMerkleRoot()`, persistensi state disk (`OracleStateStore`), pemulihan callback tertunda setelah restart, serta HTTP health/metrics server (`ORACLE_HEALTH_PORT`).

3. **External Registry Mock (`registry-mock/`)**
   - Simulasi API DPT eksternal untuk pengujian lokal (`/health`, `/api/dpt/voters`, `/api/dpt/verify-eligibility`) dengan dukungan proteksi `x-api-key` (`EXTERNAL_REGISTRY_API_KEY`) dan blokir startup pada `NODE_ENV=production`.

## Perintah Pengujian
```bash
# Backend unit tests
npm test --prefix backend -- --runInBand

# Backend E2E tests (termasuk T07 jika PostgreSQL aktif)
npm run test:e2e --prefix backend -- --runInBand

# Backend build
npm run build --prefix backend

# Oracle tests & typecheck
npm test --prefix oracle
npm run typecheck --prefix oracle
```
