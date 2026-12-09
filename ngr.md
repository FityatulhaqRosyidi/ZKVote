# ZKVote — Implementation Gaps

Dokumen ini mencatat pekerjaan yang belum selesai berdasarkan static review `ZKVote (2).zip` (26 November 2026), dibandingkan dengan alur e-voting pada system design sebelumnya. Path relatif terhadap root repository. Simpan dokumen ini di `docs/architecture/IMPLEMENTATION_GAPS.md`.

Status: **Belum** = belum ada implementasi; **Parsial** = kode tersedia tetapi belum memenuhi alur penuh; **Verifikasi** = perlu pembuktian melalui pengujian. P0 adalah blocker MVP, P1 penyempurnaan MVP, P2 pengembangan lanjutan. Prioritas merupakan rekomendasi, bukan keputusan tim.

## Pembagian tanggung jawab

Pembagian PIC berikut diusulkan berdasarkan tabel Pembagian Workload pada halaman 11 `System Design.pdf`. Penugasan lintas komponen dan pekerjaan operasional merupakan rekomendasi, bukan pembagian baru yang telah disepakati tim.

| Anggota | Tanggung jawab utama |
|---|---|
| Adit | Blockchain Besu, smart contract, deployment contract, integrasi verifier on-chain |
| Yayat | Semaphore, ZKP, kriptografi, key management, desain tally dan keamanan kriptografi |
| Jibril | Backend, database, oracle, registry mock, relayer dan integrasi tally/audit |
| Lakmen | Frontend dApp, wallet integration, integrasi kriptografi di browser dan UI audit |

**PIC** bertanggung jawab memastikan gap selesai, termasuk pengujian dan koordinasi. **Pendukung** membantu pada interface atau komponen miliknya. **Bersama** berarti setiap anggota mendokumentasikan dan menguji komponen masing-masing; keputusan lintas komponen disepakati bersama.

## 1. Kondisi implementasi saat ini

| Komponen | Status | Bukti |
|---|---|---|
| Private Ethereum / Besu QBFT | Konfigurasi tersedia | `blockchain/` (4 validator, genesis dan startup scripts) |
| Election lifecycle | Parsial | `smart-contract/contracts/ElectionManager.sol` |
| Voting dan result contracts | Belum | `VotingContract.sol`, `ResultsRegistry.sol` hanya berisi SPDX dan pragma |
| Backend NestJS | Tersedia, integrasi parsial | `backend/src/app.module.ts`, modul auth, registry, election, relayer, tally, audit, blockchain |
| Database PostgreSQL | Schema, migration dan seed tersedia | `backend/prisma/` |
| Eligibility Oracle | Parsial | `oracle/src/` (snapshot verifier, sync worker, blockchain client, root reconciliation, retry) |
| External registry mock | Tersedia sebagai simulasi | `registry-mock/src/server.ts` |
| Semaphore dan ballot encryption | Library tersedia | `frontend/lib/semaphore/`, `frontend/lib/encryption/`, `packages/crypto/` |
| Frontend dApp | Belum | `frontend/app/`, `components/`, `hooks/`, `lib/blockchain/` masih scaffolding |
| Tally dan audit | Parsial | `backend/src/tally/tally.service.ts`, `backend/src/audit/audit.service.ts` |
| Automated tests | Parsial | Backend unit/E2E, oracle, crypto, Semaphore tersedia; contract tests kosong |

## 2. P0 — Blocker MVP

### 2.1. Smart contract dan integrasi ABI

- [ ] **SC-01 — Implementasikan VotingContract.** **PIC: Adit.** Pendukung: Yayat. Lokasi: `smart-contract/contracts/VotingContract.sol`. Validasi election aktif berdasarkan state dan timestamp on-chain, key ID, frozen Merkle root dan depth, scope, message yang terikat pada encrypted ballot, Semaphore proof dan nullifier. Simpan nullifier secara atomik dan emit `VoteCast` yang dapat direkonstruksi auditor. Validasi tidak boleh hanya dilakukan oleh relayer.
- [ ] **SC-02 — Integrasikan Semaphore verifier dan group contract.** **PIC: Adit.** Pendukung: Yayat, Jibril. Deploy dependency yang sesuai versi Semaphore, hubungkan election dengan grup resmi, tetapkan group administrator/oracle dan verifikasi proof di Solidity.
- [ ] **SC-03 — Implementasikan ResultsRegistry.** **PIC: Adit.** Pendukung: Jibril, Yayat. Lokasi: `smart-contract/contracts/ResultsRegistry.sol`. Publikasi jumlah suara per kandidat dan audit bundle hash hanya setelah election ditutup, batasi hak publikasi, cegah overwrite hasil final, emit event dan integrasikan `markTallied()`.
- [ ] **SC-04 — Selaraskan ABI ElectionManager.** **PIC: Adit.** Pendukung: Jibril. `backend/src/blockchain/blockchain.service.ts` dan `oracle/src/clients/blockchain-client.ts` mengharapkan `getElection()` dengan title, status, groupId, frozenMerkleRoot, encryptionKeyId, startTime, endTime. Contract aktual mengembalikan struct dengan id, keyId, merkleRoot, merkleTreeDepth, startTime, endTime, StoredStatus, exists. Ini bukan sekadar perbedaan nama: layout dan tipe return berbeda. Event `ElectionCreated` juga tidak cocok. Gunakan ABI hasil compile dan sepakati satu model data. Gunakan effective status untuk fase berbasis waktu; jangan menyamakan ordinal StoredStatus dengan status backend.
- [ ] **SC-05 — Sinkronkan konfigurasi kandidat dan grup.** **PIC: Adit.** Pendukung: Jibril, Yayat. Tentukan source of truth untuk kandidat, groupId, encryption key dan status; kunci konfigurasi setelah registrasi berakhir. Saat ini metadata kandidat berada di backend, sedangkan ElectionManager tidak memiliki daftar kandidat/groupId.
- [ ] **SC-06 — Implementasikan deployment scripts.** **PIC: Adit.** Pendukung: Jibril, Lakmen. `smart-contract/scripts/` masih kosong. Deploy ElectionManager, Semaphore, VotingContract, ResultsRegistry, set role termasuk RESULTS_ROLE, buat group dan distribusikan address/ABI ke backend, oracle dan frontend.
- [ ] **SC-07 — Samakan encoding lintas bahasa.** **PIC: Yayat.** Pendukung: Adit. `packages/crypto/ballot-format.ts` dan `castVote()` harus memiliki test vector identik untuk scope, message, keyId, encoding ballot dan field reduction. Tinjau modulus SNARK_FIELD dan perilaku hashing Semaphore sebelum mengunci interface.

### 2.2. Blockchain dan konfigurasi

- [ ] **BC-01 — Selaraskan chain ID.** **PIC: Adit.** Pendukung: Jibril, Lakmen, Yayat. Genesis menetapkan `20261112`, sedangkan `backend/.env.example` dan `oracle/.env.example` menggunakan `1337`. Perbedaan ini memengaruhi scope, transaksi dan konfigurasi wallet. Samakan nilai aktual di semua komponen.
- [ ] **BC-02 — Siapkan konfigurasi alamat contract dan akun.** **PIC: Adit.** Pendukung: Jibril, Lakmen. Pastikan address bukan placeholder, akun pengirim memiliki otorisasi/saldo yang diperlukan, dan RPC dapat diakses. Buat preflight check chain ID, contract bytecode, role dan health node.
- [ ] **BC-03 — Uji integrasi nyata.** **PIC: Adit.** Pendukung: Jibril, Yayat, Lakmen. Jalankan empat validator, deploy contract, registrasikan anggota, kirim proof, verifikasi receipt dan hasil tally melalui RPC aktual.

### 2.3. Oracle dan registrasi pemilih

- [ ] **OR-01 — Hubungkan external eligibility source ke alur utama.** **PIC: Jibril.** `ExternalEligibilitySourceClient` tersedia tetapi entrypoint `oracle/src/index.ts` dan sync worker belum menggunakannya untuk pemeriksaan kelayakan setiap registrasi. Backend menggunakan `voter.isEligible` dari DB. Tentukan apakah external registry menjadi sumber otoritatif, kemudian integrasikan pemeriksaan sebelum commitment diterima/dikirim on-chain. Mock tidak boleh dianggap DPT nyata.
- [ ] **OR-02 — Hubungkan group root dengan ElectionManager.** **PIC: Jibril.** Pendukung: Adit, Yayat. Sync worker sudah memiliki addMember, root reconciliation dan callback, tetapi belum terlihat alur lengkap untuk menetapkan `ElectionManager.setMerkleRoot()` dan membekukan root resmi sebelum voting. Pastikan root, depth, urutan commitment dan groupId konsisten.
- [ ] **OR-03 — Hilangkan hardcode election.** **PIC: Jibril.** `oracle/src/index.ts` menggunakan `electionIds: [1]`; sediakan discovery/config untuk election yang aktif.
- [ ] **OR-04 — Persist state oracle.** **PIC: Jibril.** `OracleStateStore` mendukung state file, tetapi entrypoint membuatnya tanpa path. Hubungkan persistent storage agar snapshot version dan state registrasi bertahan setelah restart; uji recovery dan idempotensi.
- [ ] **OR-05 — Validasi callback registrasi.** **PIC: Jibril.** Pendukung: Adit. `confirmOnChainRegistrations()` menerima tx hash dan leaf index dari oracle. Verifikasi receipt/event atau dokumentasikan secara eksplisit trust terhadap oracle; pastikan callback terikat snapshot dan election serta aman terhadap replay/partial failure.

### 2.4. Backend relayer, tally dan audit

- [ ] **BE-01 — Selesaikan relayer on-chain.** **PIC: Jibril.** Pendukung: Adit, Yayat. `relayer.service.ts` sudah melakukan pre-validation, penyimpanan log, antrean nonce dan RPC. Uji terhadap VotingContract nyata; tangani kegagalan RPC pada nullifier check (saat ini catch mengembalikan false), timeout receipt dan rekonsiliasi transaksi yang mungkin sudah berhasil. Bedakan status unknown/pending dari reverted.
- [ ] **BE-02 — Jadikan chain sebagai source of truth tally.** **PIC: Jibril.** Pendukung: Adit, Yayat. `tally.service.ts::collectVoteCastBallots()` dapat menerima ballot langsung dari DTO, dan `skipOnChainPublish` dapat melewati publikasi. Batasi opsi ini untuk test/dev; pada jalur resmi ambil seluruh event sah dari contract pada batas block yang ditentukan, cegah duplikasi/omisi dan verifikasi hasil publikasi sebelum FINALIZED.
- [ ] **BE-03 — Sinkronkan lifecycle.** **PIC: Jibril.** Pendukung: Adit. `election.service.ts` menggunakan sync dengan DTO dan DB; pastikan status voting, root, jadwal dan key cocok dengan chain aktual. Jangan mengizinkan override metadata kritis selama voting.
- [ ] **BE-04 — Perbaiki verifikasi receipt.** **PIC: Jibril.** Pendukung: Adit, Lakmen. `audit.service.ts::verifyBallotReceipt()` mengembalikan `verified: true` ketika log relayer ditemukan, bahkan tanpa bukti confirmed on-chain. Bedakan log lokal, receipt sukses, event VoteCast dan inclusion in tally. Sediakan verifikasi independen dari database backend.
- [ ] **BE-05 — Finalisasi proses tally.** **PIC: Jibril.** Pendukung: Adit, Yayat. Dekripsi dan audit bundle sudah diimplementasikan; integrasikan contract publikasi nyata, cegah tally ulang yang mengubah hasil final, serta tangani kegagalan antara publikasi on-chain dan commit DB.

### 2.5. Frontend dApp

`frontend/package.json` belum memiliki dependency atau script aplikasi. Library kriptografi tersedia, tetapi belum ada aplikasi yang dapat dijalankan sebagai UI.

- [ ] **FE-01 — Setup Next.js + TypeScript** **PIC: Lakmen.**, root layout, routing, dependencies, build/dev scripts dan konfigurasi environment.
- [ ] **FE-02 — Integrasi wagmi/viem dan MetaMask** **PIC: Lakmen.** Pendukung: Adit., private chain, ABI/address, wallet admin dan error handling.
- [ ] **FE-03 — Halaman admin:** **PIC: Lakmen.** Pendukung: Adit, Jibril. buat election, kandidat, jadwal, public key, registrasi, freeze group, buka/tutup voting dan tally.
- [ ] **FE-04 — Halaman pemilih:** **PIC: Lakmen.** Pendukung: Jibril, Yayat. login, eligibility, create/load Semaphore identity, penyimpanan terenkripsi, registrasi commitment dan status konfirmasi.
- [ ] **FE-05 — Halaman voting:** **PIC: Lakmen.** Pendukung: Yayat, Jibril. ambil konfigurasi/group resmi, pilih kandidat, generate encrypted ballot dan proof di browser, submit ke relayer anonim, tampilkan status dan receipt. Jangan kirim secret/plaintext ke backend.
- [ ] **FE-06 — Halaman hasil dan audit:** **PIC: Lakmen.** Pendukung: Jibril, Adit. tampilkan hasil final, verifikasi receipt dan audit package dengan data chain.
- [ ] **FE-07 — UX dan recovery:** **PIC: Lakmen.** Pendukung: Yayat, Jibril. loading proof, retry, wallet/RPC error, passphrase/identity recovery sebelum freeze, dan status election.

## 3. P1 — Penguatan keamanan dan kelengkapan MVP

### 3.1. Kriptografi

- [ ] **CR-01 — Tentukan desain enkripsi final.** **PIC: Yayat.** Pendukung: Adit, Jibril, Lakmen. System design awal menyebut ElGamal dan homomorphic tally; repository saat ini memakai RSA-OAEP + AES-GCM dan dekripsi individual. Pilih mempertahankan hybrid encryption sebagai MVP dengan batasan eksplisit atau migrasi ke EC-ElGamal. Jangan mengklaim homomorphic tally pada implementasi sekarang.
- [ ] **CR-02 — Ballot validity proof.** **PIC: Yayat.** Pendukung: Adit, Lakmen. Semaphore membuktikan membership dan binding ciphertext, bukan validitas kandidat di dalam plaintext. Tally sekarang memeriksa kandidat setelah dekripsi dan mencatat ballot invalid. Jika persyaratan adalah menolak ballot tidak sah sebelum pencatatan, tambahkan proof validitas yang kompatibel dengan skema enkripsi final, beserta verifier on-chain.
- [ ] **CR-03 — Verifiable tally.** **PIC: Yayat.** Pendukung: Adit, Jibril. Audit bundle hash adalah komitmen terhadap data hasil, bukan bukti kebenaran dekripsi. Definisikan metode verifikasi hasil independen. Jika menggunakan EC-ElGamal, pertimbangkan proof dekripsi agregat (misalnya Chaum–Pedersen).
- [ ] **CR-04 — Key management.** **PIC: Yayat.** Pendukung: Jibril, Lakmen. Key generation sudah tersedia; tentukan custody private key, backup, akses, rotasi, kebijakan kehilangan key, dan larangan membuka ballot sebelum election ditutup. Jangan gunakan development secrets pada deployment publik.
- [ ] **CR-05 — Privacy threat model.** **PIC: Yayat.** Pendukung: Jibril, Lakmen, Adit. Relayer memiliki privacy logging interceptor yang menghapus header tertentu, tetapi tidak menjamin unlinkability terhadap reverse proxy, IP, timing atau operator yang berkolusi. Dokumentasikan batasan; pisahkan session registrasi dari voting dan minimalkan log jaringan.

### 3.2. Operasional dan dokumentasi

- [ ] **OP-01 — Harden configuration.** **PIC: Jibril.** Pendukung: Adit, Yayat, Lakmen. Wajibkan secret yang kuat pada lingkungan non-dev (JWT, admin/oracle API key, registry signing key, akun relayer); hapus fallback development key pada mode production; batasi RPC/CORS dan akses registry mock.
- [ ] **OP-02 — Deployment stack lengkap.** **PIC: Adit.** Pendukung: Jibril, Lakmen. Compose blockchain dan database tersedia terpisah; tambahkan build/container dan orkestrasi backend, oracle, frontend, registry mock, health checks, volume, startup order dan reverse proxy sesuai kebutuhan.
- [ ] **OP-03 — Observability dan recovery.** **PIC: Jibril.** Pendukung: Adit, Yayat. Monitoring quorum, RPC, backlog relayer, oracle sync, backup database, state oracle dan key material; hindari log yang menghubungkan identitas dengan ballot.
- [ ] **OP-04 — CI/CD.** **PIC: Adit.** Pendukung: Jibril, Yayat, Lakmen. Tambahkan workflow build, lint/typecheck, unit tests, crypto tests, contract tests dan integration tests; jangan gunakan secret production pada pipeline test.
- [ ] **DOC-01 — Perbarui `docs/architecture/README.md`.** **PIC: Bersama.** Sinkronkan status backend, oracle, registry mock dan test terbaru. Lengkapi `docs/api/`, `docs/security/`, `docs/user-guide/` (masih scaffolding), serta README root dengan setup dan command.
- [ ] **DOC-02 — Threat model dan trust assumptions.** **PIC: Yayat.** Pendukung: Adit, Jibril, Lakmen. Jelaskan trusted registry/oracle, key holder, admin, validator, relayer, frontend, censorship, coercion dan perbedaan verifikasi inclusion versus kebenaran tally.

## 4. Pengujian

### 4.1. Suite yang sudah ada

| Suite | Lokasi | Command dari root | PIC pemeliharaan |
|---|---|---|---|
| Crypto E2E off-chain | `tests/crypto/e2e.ts` | `npm ci && npm run test:crypto` | Yayat |
| Semaphore | `tests/semaphore/test-voting.js` | `npm ci --prefix tests/semaphore && npm test --prefix tests/semaphore` | Yayat |
| Backend unit | `backend/src/**/*.spec.ts` | `npm ci --prefix backend && npm run prisma:generate --prefix backend && npm test --prefix backend -- --runInBand` | Jibril |
| Backend E2E | `backend/test/zkvote-flow.e2e-spec.ts` | `npm run test:e2e --prefix backend -- --runInBand` | Jibril |
| Oracle | `oracle/test/*.test.ts` | `npm install --prefix oracle && npm test --prefix oracle` | Jibril |

Backend E2E mencakup sync election, login/registrasi, signed snapshot, callback oracle, relayer, tally dan audit. Namun Prisma, BlockchainService dan Semaphore verification menggunakan mock pada suite ini; bukan bukti transaksi Besu nyata.

Oracle tests mencakup snapshot signature, expiry, replay, commitment bounds, external registry mock, addMember, root reconciliation, callback recovery dan retry. Oracle blockchain tests menggunakan simulasi client, bukan deployment Besu nyata.

Jalankan build/typecheck tambahan:

```bash
npm run build --prefix backend
npm run typecheck --prefix oracle
cd smart-contract
npm ci
npx hardhat compile
npx hardhat test
```

Hardhat test directory masih kosong. `registry-mock/package.json` memiliki script test, tetapi tidak ada dedicated `registry-mock/test/` pada ZIP; pengujian mock registry terdapat di oracle suite. Frontend belum memiliki test/build scripts. Instalasi dan command di atas belum dieksekusi dalam review ini; gunakan environment dan dependency sesuai package masing-masing.

### 4.2. Test yang perlu ditambahkan

| ID | Prioritas | Test | Kriteria lulus | PIC | Pendukung |
|---|---|---|---|---|---|
| T01 | P0 | ElectionManager contract | Role, lifecycle, timestamp, freeze root dan invalid transition benar | Adit | — |
| T02 | P0 | VotingContract | Proof sah diterima; root/scope/message salah, proof palsu, double vote dan voting di luar jadwal ditolak | Adit | Yayat |
| T03 | P0 | ResultsRegistry | Publikasi hanya setelah closed, unauthorized/overwrite ditolak | Adit | Jibril |
| T04 | P0 | ABI dan hash parity | TS/Solidity menghasilkan scope dan message yang sama; decoding election benar | Yayat | Adit, Jibril |
| T05 | P0 | Besu E2E | Registry -> oracle -> group -> freeze -> proof -> relayer -> chain -> tally -> result -> audit berjalan tanpa mock | Adit | Jibril, Yayat, Lakmen |
| T06 | P0 | Frontend browser E2E | Identity, proof, encryption, submission dan receipt bekerja di browser | Lakmen | Yayat, Jibril, Adit |
| T07 | P1 | Database integration | Constraint, migration, concurrent registration, transaksi dan rollback | Jibril | — |
| T08 | P1 | Relayer recovery | Timeout, RPC mati, nonce race, restart, receipt recovery tanpa suara ganda | Jibril | Adit |
| T09 | P1 | Audit adversarial | Receipt palsu, queued/reverted, ballot hilang dan hasil yang dimodifikasi terdeteksi | Jibril | Adit, Yayat, Lakmen |
| T10 | P1 | Oracle restart | Replay, partial callback, state persistence dan root reconciliation | Jibril | Adit |
| T11 | P1 | Invalid encrypted ballot | Kebijakan invalid ballot konsisten; proof validitas menolak ballot jika diimplementasikan | Yayat | Jibril, Adit |
| T12 | P1 | Blockchain resilience | Satu validator mati, jaringan tetap mencapai finalitas; quorum loss ditangani | Adit | — |
| T13 | P1 | Security/performance | Input malformed, access control, log privacy, waktu proof, gas, throughput dan tally | Bersama | — |

## 5. P2 — Pengembangan lanjutan

- [ ] **ADV-01 —** **PIC: Yayat.** Pendukung: Adit, Jibril. Threshold encryption/decryption dan distributed key generation jika membutuhkan pengurangan trust terhadap satu key holder.
- [ ] **ADV-02 —** **PIC: Jibril.** Pendukung: Adit, Yayat. Multiple relayers, validator lintas operator dan metadata privacy yang lebih kuat.
- [ ] **ADV-03 —** **PIC: Yayat.** Pendukung: Adit, Jibril, Lakmen. Coercion resistance dan receipt-freeness jika menjadi requirement; bukan properti yang diberikan Semaphore secara otomatis.
- [ ] **ADV-04 —** **PIC: Bersama.** Skalabilitas Merkle group, batching, indexing, pagination event, load testing dan browser prover optimization.

## Ringkasan penugasan gap P0/P1

| PIC | P0 | P1 | Total |
|---|---:|---:|---:|
| Adit | 9 | 2 | 11 |
| Yayat | 1 | 6 | 7 |
| Jibril | 10 | 2 | 12 |
| Lakmen | 7 | 0 | 7 |
| Bersama | 0 | 1 | 1 |

Jumlah tersebut hanya menghitung gap P0/P1, bukan test, pekerjaan P2, atau kontribusi sebagai pendukung. Jumlah task tidak merepresentasikan estimasi effort.

## 6. Urutan pengerjaan yang disarankan

1. Sepakati interface ElectionManager, group management, format ballot dan skema enkripsi final.
2. Implementasikan VotingContract dan ResultsRegistry, integrasi Semaphore, deployment scripts dan unit tests.
3. Samakan ABI, chain ID dan contract addresses; sambungkan oracle/root freeze dan backend dengan chain nyata.
4. Selesaikan frontend dan alur voting/tally/audit penuh.
5. Jalankan E2E tanpa mock, perbaiki recovery, harden deployment dan dokumentasikan batasan keamanan.

**Definition of done MVP:** pemilih sah dapat registrasi, membuat proof dan ballot di browser, mengirim suara anonim melalui relayer, memperoleh receipt on-chain, serta melihat hasil yang dipublikasikan. Double voting, proof invalid, perubahan ciphertext dan voting di luar jadwal ditolak oleh contract. Audit inclusion dapat diverifikasi dari blockchain. Jika kebenaran tally independen atau validitas plaintext sebelum pencatatan diklaim, mekanisme pembuktiannya juga harus tersedia dan diuji.

## 7. Batasan review

Review ini membaca working tree dalam ZIP, bukan branch lain dalam riwayat Git. Tidak melakukan instalasi dependency, compile, menjalankan test, deploy blockchain atau audit keamanan formal. Status tersedia berarti source code ditemukan, bukan jaminan kode berhasil dijalankan. Rekomendasi P1/P2 sebagian merupakan peningkatan desain, bukan fitur yang pasti diwajibkan untuk tugas.
