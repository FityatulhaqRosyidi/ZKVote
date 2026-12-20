# ZKVote

ZKVote adalah prototipe aplikasi pemungutan suara elektronik terdesentralisasi (dApp) pada private blockchain Hyperledger Besu. Aplikasi menggunakan Semaphore untuk membuktikan keanggotaan pemilih tanpa mengirim identitas pemilih bersama suara, serta mengenkripsi pilihan di perangkat pemilih sebelum transaksi dikirim melalui relayer.

Admin mengelola pemilihan melalui wallet, pemilih mendaftar melalui backend, dan eligibility oracle menyinkronkan commitment pemilih ke grup Semaphore. Smart contract memeriksa bukti dan nullifier untuk mencegah penggunaan ulang hak pilih dalam pemilihan yang sama. Setelah voting ditutup, layanan tally mendekripsi suara dan memublikasikan hasil ke blockchain.


## Komponen aplikasi

| Direktori | Fungsi |
|---|---|
| `blockchain/` | Private chain Besu dengan empat validator QBFT |
| `smart-contract/` | ElectionManager, VotingContract, ResultsRegistry, deployment Semaphore, dan tes Hardhat |
| `backend/` | API NestJS, autentikasi, registry pemilih, relayer, tally, audit, dan PostgreSQL/Prisma |
| `oracle/` | Worker sinkronisasi kelayakan dan keanggotaan pemilih |
| `frontend/` | dApp Next.js, integrasi MetaMask, proof dan enkripsi di browser |
| `registry-mock/` | Simulasi sumber daftar pemilih eksternal |
| `packages/` | Format ballot dan ABI yang digunakan bersama |

## System requirements

| Kebutuhan | Konfigurasi |
|---|---|
| Sistem operasi | Linux, macOS dengan Docker, atau Windows dengan Docker Desktop Linux containers dan Git Bash |
| Node.js | Major version **22** |
| Package manager | npm dengan dukungan `npm ci`; gunakan lockfile setiap komponen |
| Container runtime | Docker Engine/Desktop dan Docker Compose v2 (`docker compose`) |
| Shell private chain | Bash, `curl`, dan utilitas Unix. pada Windows gunakan launcher Git Bash |
| Database | PostgreSQL 16, disediakan oleh Docker Compose backend |
| Blockchain | Hyperledger Besu `24.12.2`, disediakan sebagai Docker image |
| Browser | Browser modern dengan Web Crypto dan ekstensi MetaMask untuk admin |


Sebagai alokasi awal development, sediakan 4 core CPU, RAM host 16 GB dengan sekitar 8 GB tersedia untuk Docker, serta ruang disk kosong 20 GB. 

| Layanan | Alamat/port default |
|---|---|
| Frontend | `http://localhost:3000` |
| Backend API | `http://localhost:3001/api` |
| Swagger | `http://localhost:3001/api/docs` |
| Registry mock (opsional) | `http://127.0.0.1:3002` |
| Oracle health | `http://127.0.0.1:3003/health` |
| PostgreSQL | `localhost:5432` |
| Besu HTTP RPC | `http://127.0.0.1:8545` |
| Besu WebSocket RPC | `ws://127.0.0.1:8546` |
| Chain ID | `20261112` |

## 1. Persiapan repository

Jalankan dari root repository:

```bash
npm ci
npm --prefix smart-contract ci
npm --prefix backend ci
npm --prefix oracle ci
npm --prefix frontend ci
```


jika file konfigurasi belum ada, salin file konfigurasi contoh

**Bash / Git Bash:**

```bash
cp -n backend/.env.example backend/.env
cp -n oracle/.env.example oracle/.env
cp -n frontend/.env.example frontend/.env.local
```

**PowerShell (instalasi pertama):**

```powershell
Copy-Item backend/.env.example backend/.env
Copy-Item oracle/.env.example oracle/.env
Copy-Item frontend/.env.example frontend/.env.local
```


## 2. Menjalankan private chain

Pastikan Docker sudah berjalan. Dari root repository, gunakan salah satu cara berikut.

**Linux/macOS:**

```bash
npm run chain:up
```

**Windows melalui Git Bash:**

```bash
cd /d/Github/ZKVote  # Sesuaikan dengan lokasi clone
bash blockchain/besu/scripts/up-git-bash.sh
```

Skrip akan membuat key validator dan genesis jika belum tersedia, menjalankan empat validator, menunggu RPC serta blok pertama hingga sekitar 90 detik, lalu melakukan deployment kontrak jika belum terpasang.

Startup berhasil ditandai dengan pesan `Besu QBFT is live` dan selesainya deployment atau deteksi kontrak yang sudah terpasang. Empat validator membutuhkan sedikitnya tiga validator aktif untuk melanjutkan konsensus QBFT.

Periksa status dan log:

```bash
docker compose -f blockchain/docker-compose.yml ps
docker compose -f blockchain/docker-compose.yml logs --tail=100 validator1
```



## 3. Deployment smart contract ke private chain

`chain:up` sudah menangani compile dan deployment awal. Untuk menjalankan tahapan secara manual, mulai chain tanpa deployment:

```bash
# Linux/macOS
npm run chain:start-only

# Alternatif Windows Git Bash
# bash blockchain/besu/scripts/up-git-bash.sh --no-deploy
```

Kemudian, dari root:

```bash
npm run contracts:compile
npm run contracts:deploy
npm run contracts:preflight
```


### Integrasi alamat kontrak

Salin alamat bagian `contracts` dari manifest deployment ke file environment. 

| Entri manifest | Backend `.env` | Frontend `.env.local` |
|---|---|---|
| `ElectionManager` | `ELECTION_MANAGER_ADDRESS` | `NEXT_PUBLIC_ELECTION_MANAGER_ADDRESS` |
| `VotingContract` | `VOTING_CONTRACT_ADDRESS` | `NEXT_PUBLIC_VOTING_CONTRACT_ADDRESS` |
| `ResultsRegistry` | `RESULTS_REGISTRY_ADDRESS` | `NEXT_PUBLIC_RESULTS_REGISTRY_ADDRESS` |
| `Semaphore` | `SEMAPHORE_CONTRACT_ADDRESS` | `NEXT_PUBLIC_SEMAPHORE_CONTRACT_ADDRESS` |

Oracle menggunakan `ELECTION_MANAGER_ADDRESS` dan `SEMAPHORE_CONTRACT_ADDRESS` yang sama dengan backend. Pastikan `CHAIN_ID=20261112` pada backend/oracle dan `NEXT_PUBLIC_BESU_CHAIN_ID=20261112` pada frontend. Restart layanan setelah mengubah environment.

## 4. Database dan backend

Jalankan dari direktori `backend`:

```bash
cd backend
npm run db:up
docker compose ps
```

Tunggu PostgreSQL berstatus `healthy`, kemudian jalankan

```bash
npm run prisma:generate
npm run prisma:migrate
npm run prisma:seed
npm run start:dev
```

Backend tersedia di `http://localhost:3001/api`, healthcheck di `/api/health`, dan dokumentasi API di `/api/docs`.


## 5. Deployment dan integrasi oracle

Oracle adalah layanan off-chain yang berjalan terus-menerus. Jalankan setelah backend, database, dan kontrak siap.



Lengkapi variabel berikut:

| Variabel | Ketentuan integrasi |
|---|---|
| `ELECTION_MANAGER_ADDRESS` | Alamat ElectionManager dari manifest |
| `SEMAPHORE_CONTRACT_ADDRESS` | Alamat Semaphore dari manifest |
| `ORACLE_PRIVATE_KEY` | Akun oracle sesuai role deployment dan administrator grup |
| `ORACLE_API_KEY` | Harus sama dengan `ORACLE_API_KEY` backend |
| `REGISTRY_SIGNER_ADDRESS` | Alamat publik dari `REGISTRY_SIGNING_KEY` backend |


jalankan di terminal terpisah:

```bash
cd oracle
npm run typecheck
npm run build
npm start
```


## 6. Menjalankan dApp

jalankan di terminal terpisah:

```bash
cd frontend
npm run dev
```

Untuk menjalankan hasil build Next.js:

```bash
npm run build
npm start
```


Untuk admin, hubungkan MetaMask ke jaringan berikut:

| Pengaturan | Nilai |
|---|---|
| Network name | ZKVote Besu QBFT |
| RPC URL | `http://127.0.0.1:8545` |
| Chain ID | `20261112` |
| Currency symbol | ETH |

Gunakan akun yang memiliki `ADMIN_ROLE` sesuai manifest. Untuk development, akun bawaan tersedia di `smart-contract/hardhat.config.ts`. 

Alur penggunaan:

1. Admin membuka `/admin`, membuat pemilihan, serta memastikan kandidat dan key tersinkron dengan backend.
2. Pemilih membuka `/elections`, login, membuat/memulihkan identitas, dan mendaftarkan commitment.
3. Tunggu oracle mengonfirmasi keanggotaan sebelum admin memfinalisasi registrasi dan membuka voting.
4. Pemilih membuka `/vote`, memilih kandidat, membuat proof, dan mengirim suara terenkripsi.
5. Periksa receipt pada `/receipt`.
6. Admin menutup voting dan menjalankan tally; periksa hasil serta audit pada `/audit`.


## 7. Pengujian

Jalankan dari root repository:

```bash
npm run contracts:test
npm --prefix backend test -- --runInBand
npm --prefix oracle test
npm run test:crypto
npm run contracts:preflight
npm run contracts:e2e:besu
```


## 8. Menghentikan layanan

Tekan `Ctrl+C` pada terminal frontend, backend, dan oracle,, lalu dari root:



## Dokumentasi tambahan

- (link video)