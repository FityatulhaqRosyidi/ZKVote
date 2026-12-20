// Alat bantu demo ZKVote. Jalankan dari root repository setelah Besu, backend, dan oracle aktif.
//   node demo-chain.mjs siapkan        buat satu pemilihan di chain + backend (ID dan kuncinya dijamin sama)
//   node demo-chain.mjs sinkron [id]   samakan status backend dengan chain (dipakai setelah Close Voting)
//   node demo-chain.mjs log [id]       tampilkan event kontrak langsung dari Besu
//   node demo-chain.mjs tx <hash>      tampilkan receipt satu transaksi beserta event-nya
import { readFileSync } from "node:fs";
import { Contract, Interface, JsonRpcProvider, Wallet } from "ethers";

const baca = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const API = process.env.API_URL ?? "http://127.0.0.1:3001/api";
const ADMIN_API_KEY = process.env.ADMIN_API_KEY ?? "zkvote-admin-secret-key";
// Akun admin development bawaan Hardhat (#0), bukan untuk produksi.
const ADMIN_KEY = process.env.ADMIN_PRIVATE_KEY ?? "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

const rpc = new JsonRpcProvider(process.env.BESU_RPC_URL ?? "http://127.0.0.1:8545");
const alamat = baca("./smart-contract/deployments/besu.json").contracts;
const NAMA = ["ElectionManager", "Semaphore", "VotingContract", "ResultsRegistry"];
const abi = Object.fromEntries(NAMA.map((n) => [n, new Interface(baca(`./packages/contracts/abis/${n}.json`))]));
const namaDari = (a) => NAMA.find((n) => alamat[n].toLowerCase() === a.toLowerCase());
const pendek = (v) => { const s = String(v); return s.length > 24 ? `${s.slice(0, 12)}...${s.slice(-6)}` : s; };

function tampilkan(log) {
  const nama = namaDari(log.address);
  const e = nama && abi[nama].parseLog(log);
  if (!e) return;
  const isi = e.fragment.inputs.map((p, i) => `${p.name}=${pendek(e.args[i])}`).join("  ");
  console.log(`blok #${log.blockNumber}  ${nama}.${e.name}\n    tx ${log.transactionHash}\n    ${isi}`);
}

async function api(path, body) {
  const r = await fetch(API + path, body && { method: "POST", headers: { "content-type": "application/json", "x-admin-api-key": ADMIN_API_KEY }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(`${path}: ${JSON.stringify(j.message ?? j)}`);
  return j;
}

async function siapkan() {
  const em = new Contract(alamat.ElectionManager, abi.ElectionManager, new Wallet(ADMIN_KEY, rpc));
  const id = Number(await em.nextElectionId());
  if (id !== 1) throw new Error(`pemilihan berikutnya di kontrak ini adalah #${id}, sedangkan registry-mock hanya mengizinkan pemilih untuk #1. Deploy ulang kontrak dulu.`);
  const mulai = Math.floor(Date.now() / 1000) - 60; // sudah lewat, jadi voting terbuka begitu daftar pemilih dibekukan
  const selesai = mulai + 24 * 3600;
  const title = "Pemilihan Ketua BEM KM 2026";
  const candidates = [
    { candidateId: "1", name: "Paslon 01 — Pratama & Nabila", vision: "Transformasi digital dan transparansi kemahasiswaan" },
    { candidateId: "2", name: "Paslon 02 — Bagas & Larasati", vision: "Kolaborasi inklusif dan advokasi responsif" },
    { candidateId: "3", name: "Paslon 03 — Farhan & Kirana", vision: "Inovasi karya dan kemandirian mahasiswa" },
  ];
  const meta = { title, description: "Demo ZKVote", candidates, startTime: new Date(mulai * 1000).toISOString(), endTime: new Date(selesai * 1000).toISOString() };
  // Nomor grup harus sudah benar sebelum pemilihan muncul di chain, kalau tidak oracle berhenti melayaninya.
  const semaphore = new Contract(alamat.Semaphore, abi.Semaphore, rpc);
  await api(`/elections/${id}/sync`, { ...meta, semaphoreGroupId: String(await semaphore.groupCounter()) });
  const { keyId } = await api(`/elections/${id}/config`);
  const tx = await em.createElection(title, keyId, [1n, 2n, 3n], mulai, selesai);
  const r = await tx.wait();
  await api(`/elections/${id}/sync`, { title });
  console.log(`Pemilihan #${id} siap. Blok #${r.blockNumber}, tx ${tx.hash}`);
}

async function sinkron(id = 1) {
  await api(`/elections/${id}/sync`, {});
  const { status } = await api(`/elections/${id}/config`);
  console.log(`Pemilihan #${id}: ${status}`);
}

async function log(id) {
  const semua = await rpc.getLogs({ address: NAMA.map((n) => alamat[n]), fromBlock: 0, toBlock: "latest" });
  for (const l of semua) {
    const e = abi[namaDari(l.address)].parseLog(l);
    const pid = e?.fragment.inputs.some((p) => p.name === "electionId") ? e.args.electionId : null;
    if (!id || pid === BigInt(id)) tampilkan(l);
  }
  console.log(`\nBlok terbaru: #${await rpc.getBlockNumber()}`);
}

async function tx(hash) {
  const r = await rpc.getTransactionReceipt(hash);
  if (!r) throw new Error("Transaksi tidak ditemukan di chain ini.");
  console.log(`status   ${r.status === 1 ? "berhasil" : "gagal"}\nblok     #${r.blockNumber}\npengirim ${r.from}  (relayer, bukan pemilih)\ntujuan   ${r.to}  (${namaDari(r.to) ?? "?"})\ngas      ${r.gasUsed}\n\nevent:`);
  r.logs.forEach(tampilkan);
}

const [perintah, arg] = process.argv.slice(2);
const aksi = { siapkan, sinkron, log, tx }[perintah];
if (!aksi || (perintah === "tx" && !arg)) { console.log("Pakai: node demo-chain.mjs siapkan | sinkron [id] | log [id] | tx <hash>"); process.exit(1); }
await aksi(arg).catch((e) => { console.error("Gagal:", e.shortMessage ?? e.message); process.exitCode = 1; });
rpc.destroy();
