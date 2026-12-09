import assert from "node:assert/strict";
import * as fs from "fs";
import * as path from "path";
import { ethers, network } from "hardhat";
import { Group, Identity, generateProof } from "@semaphore-protocol/core";
import {
  ballotMessage,
  decryptBallot,
  electionScope,
  encryptBallot,
  generateElectionKeyPair,
  publicKeyId,
} from "./lib/ballot-helpers";

async function main() {
  console.log(`=== ZKVote Live Besu E2E Integration Test (${network.name}) ===`);

  const manifestPath = path.join(
    __dirname,
    "..",
    "deployments",
    `${network.name}.json`
  );
  if (!fs.existsSync(manifestPath)) {
    throw new Error(
      `Missing ${manifestPath}. Run "npx hardhat run scripts/deploy.ts --network ${network.name}" first.`
    );
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

  // Use a standard JsonRpcProvider on Besu so eth_estimateGas targets "latest"
  // (Hardhat's provider defaults estimateGas to "pending", where Besu uses a sentinel timestamp).
  const rpcUrl = process.env.BESU_RPC_URL || "http://127.0.0.1:8545";
  const provider =
    network.name === "besu"
      ? new ethers.JsonRpcProvider(rpcUrl)
      : ethers.provider;

  let admin: any;
  let relayer: any;
  let oracle: any;
  if (network.name === "besu") {
    admin = new ethers.Wallet(
      process.env.DEPLOYER_PRIVATE_KEY ||
        "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
      provider
    );
    relayer = new ethers.Wallet(
      process.env.RELAYER_PRIVATE_KEY ||
        "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
      provider
    );
    oracle = new ethers.Wallet(
      process.env.ORACLE_PRIVATE_KEY ||
        "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
      provider
    );
  } else {
    [admin, relayer, oracle] = await ethers.getSigners();
  }

  const { chainId } = await provider.getNetwork();
  console.log(`Chain ID: ${chainId}`);
  console.log(`Admin:   ${admin.address}`);
  console.log(`Relayer: ${relayer.address}`);
  console.log(`Oracle:  ${oracle.address}`);

  const semaphoreArtifact = JSON.parse(
    fs.readFileSync(
      path.join(
        __dirname,
        "..",
        "artifacts",
        "@semaphore-protocol/contracts/Semaphore.sol/Semaphore.json"
      ),
      "utf8"
    )
  );
  const emArtifact = JSON.parse(
    fs.readFileSync(
      path.join(
        __dirname,
        "..",
        "artifacts",
        "contracts/ElectionManager.sol/ElectionManager.json"
      ),
      "utf8"
    )
  );
  const vcArtifact = JSON.parse(
    fs.readFileSync(
      path.join(
        __dirname,
        "..",
        "artifacts",
        "contracts/VotingContract.sol/VotingContract.json"
      ),
      "utf8"
    )
  );
  const rrArtifact = JSON.parse(
    fs.readFileSync(
      path.join(
        __dirname,
        "..",
        "artifacts",
        "contracts/ResultsRegistry.sol/ResultsRegistry.json"
      ),
      "utf8"
    )
  );

  const semaphore = new ethers.Contract(
    manifest.contracts.Semaphore,
    semaphoreArtifact.abi,
    provider
  );
  const electionManager = new ethers.Contract(
    manifest.contracts.ElectionManager,
    emArtifact.abi,
    provider
  );
  const votingContract = new ethers.Contract(
    manifest.contracts.VotingContract,
    vcArtifact.abi,
    provider
  );
  const resultsRegistry = new ethers.Contract(
    manifest.contracts.ResultsRegistry,
    rrArtifact.abi,
    provider
  );

  // 1. Admin creates election on ElectionManager (auto-creates Semaphore group!)
  console.log("\n[1] Creating election & Semaphore group on-chain...");
  const { publicKey, privateKey } = await generateElectionKeyPair();
  const keyId = publicKeyId(publicKey);
  const latestBlock = await provider.getBlock("latest");
  const now = BigInt(latestBlock!.timestamp);
  const startTime = now + 600n;
  const endTime = now + 7200n;

  const createTx = await electionManager
    .connect(admin)
    .createElection("Pemilihan BEM Besu E2E", keyId, [1n, 2n], startTime, endTime);
  const createReceipt = await createTx.wait();
  const electionId = (await electionManager.nextElectionId()) - 1n;

  const [title, statusBefore, groupId, frozenRootBefore] =
    await electionManager.getElection(electionId);
  assert.equal(title, "Pemilihan BEM Besu E2E");
  assert.equal(statusBefore, 1n, "Expected REGISTRATION (1)");
  assert.equal(frozenRootBefore, ethers.ZeroHash, "Expected unfrozen root");
  console.log(
    `  PASS: electionId=${electionId}, groupId=${groupId}, block=#${createReceipt!.blockNumber}`
  );

  // 2. Oracle registers 4 voter commitments directly into on-chain Semaphore group
  console.log("\n[2] Oracle registering 4 voter commitments on Semaphore...");
  const voters = [
    new Identity(),
    new Identity(),
    new Identity(),
    new Identity(),
  ];
  const offchainGroup = new Group(voters.map((v) => v.commitment));

  const addOneTx = await semaphore
    .connect(oracle)
    .addMember(groupId, voters[0].commitment);
  await addOneTx.wait();

  const addBatchTx = await semaphore
    .connect(oracle)
    .addMembers(
      groupId,
      voters.slice(1).map((v) => v.commitment)
    );
  const addBatchReceipt = await addBatchTx.wait();

  const onchainRoot = await semaphore.getMerkleTreeRoot(groupId);
  const onchainDepth = await semaphore.getMerkleTreeDepth(groupId);
  const onchainSize = await semaphore.getMerkleTreeSize(groupId);

  assert.equal(onchainSize, 4n);
  assert.equal(onchainRoot, offchainGroup.root, "On-chain & off-chain Merkle root mismatch!");
  assert.equal(onchainDepth, BigInt(offchainGroup.depth), "Tree depth mismatch!");
  console.log(
    `  PASS: 4 members registered (block=#${addBatchReceipt!.blockNumber}), root=${onchainRoot}, depth=${onchainDepth}`
  );

  // 3. Admin freezes election (snapshots live Semaphore root & depth) and opens voting
  console.log("\n[3] Freezing Merkle root & opening voting...");
  await (await electionManager.connect(admin).freezeElection(electionId)).wait();
  const [, , , frozenRootAfter] = await electionManager.getElection(electionId);
  assert.equal(BigInt(frozenRootAfter), onchainRoot);

  await (await electionManager.connect(admin).openVotingNow(electionId)).wait();
  assert.equal(await electionManager.isVotingOpen(electionId), true);
  console.log("  PASS: Merkle root frozen & voting open");

  // 4. Cross-language scope & message parity check (packages/crypto/ballot-format.ts vs Solidity)
  console.log("\n[4] Verifying TS <-> Solidity scope & ballotMessage parity...");
  const votingAddress = await votingContract.getAddress();
  const offchainScopeVal = electionScope({
    electionId,
    chainId,
    votingContract: votingAddress,
  });
  const onchainScopeVal = await votingContract.computeScope(electionId);
  assert.equal(onchainScopeVal, offchainScopeVal, "Scope parity mismatch!");

  const ballot0 = await encryptBallot(electionId, "1", publicKey);
  const offchainMsg0 = ballotMessage(ballot0);
  const onchainMsg0 = await votingContract.computeBallotMessage(electionId, {
    version: ballot0.version,
    keyId: ballot0.keyId,
    iv: ballot0.iv,
    wrappedKey: ballot0.wrappedKey,
    ciphertext: ballot0.ciphertext,
  });
  assert.equal(onchainMsg0, offchainMsg0, "ballotMessage parity mismatch!");
  console.log("  PASS: TS and Solidity produce identical scope & ballotMessage");

  // 5. Relayer submits 2 real Groth16 ZK votes on live Besu
  console.log("\n[5] Relayer submitting 2 real Groth16 ZK votes to Besu...");
  const proof0 = await generateProof(voters[0], offchainGroup, offchainMsg0, offchainScopeVal);
  const cast0Tx = await votingContract.connect(relayer).castVote(
    electionId,
    {
      version: ballot0.version,
      keyId: ballot0.keyId,
      iv: ballot0.iv,
      wrappedKey: ballot0.wrappedKey,
      ciphertext: ballot0.ciphertext,
    },
    {
      merkleTreeDepth: BigInt(proof0.merkleTreeDepth),
      merkleTreeRoot: BigInt(proof0.merkleTreeRoot),
      nullifier: BigInt(proof0.nullifier),
      message: BigInt(proof0.message),
      scope: BigInt(proof0.scope),
      points: proof0.points.map((p) => BigInt(p)) as [
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint
      ],
    }
  );
  const cast0Receipt = await cast0Tx.wait();
  console.log(
    `  PASS: Vote #1 mined on Besu block=#${cast0Receipt!.blockNumber}, gasUsed=${cast0Receipt!.gasUsed}`
  );

  const ballot1 = await encryptBallot(electionId, "2", publicKey);
  const offchainMsg1 = ballotMessage(ballot1);
  const proof1 = await generateProof(voters[1], offchainGroup, offchainMsg1, offchainScopeVal);
  const cast1Tx = await votingContract.connect(relayer).castVote(
    electionId,
    {
      version: ballot1.version,
      keyId: ballot1.keyId,
      iv: ballot1.iv,
      wrappedKey: ballot1.wrappedKey,
      ciphertext: ballot1.ciphertext,
    },
    {
      merkleTreeDepth: BigInt(proof1.merkleTreeDepth),
      merkleTreeRoot: BigInt(proof1.merkleTreeRoot),
      nullifier: BigInt(proof1.nullifier),
      message: BigInt(proof1.message),
      scope: BigInt(proof1.scope),
      points: proof1.points.map((p) => BigInt(p)) as [
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint
      ],
    }
  );
  const cast1Receipt = await cast1Tx.wait();
  console.log(
    `  PASS: Vote #2 mined on Besu block=#${cast1Receipt!.blockNumber}, gasUsed=${cast1Receipt!.gasUsed}`
  );

  assert.equal(await votingContract.ballotCount(electionId), 2n);
  assert.equal(
    await votingContract.nullifierUsed(electionId, BigInt(proof0.nullifier)),
    true
  );

  // 6. Verify double voting is rejected on live Besu
  console.log("\n[6] Verifying double-voting rejection on Besu...");
  let doubleVoteRejected = false;
  try {
    await votingContract.connect(relayer).castVote.staticCall(
      electionId,
      {
        version: ballot0.version,
        keyId: ballot0.keyId,
        iv: ballot0.iv,
        wrappedKey: ballot0.wrappedKey,
        ciphertext: ballot0.ciphertext,
      },
      {
        merkleTreeDepth: BigInt(proof0.merkleTreeDepth),
        merkleTreeRoot: BigInt(proof0.merkleTreeRoot),
        nullifier: BigInt(proof0.nullifier),
        message: BigInt(proof0.message),
        scope: BigInt(proof0.scope),
        points: proof0.points.map((p) => BigInt(p)) as [
          bigint,
          bigint,
          bigint,
          bigint,
          bigint,
          bigint,
          bigint,
          bigint
        ],
      }
    );
  } catch {
    doubleVoteRejected = true;
  }
  assert.equal(doubleVoteRejected, true, "Double voting should have been rejected!");
  console.log("  PASS: Double voting rejected on-chain");

  // 7. Close election, fetch VoteCast events from Besu RPC, decrypt, and publish tally
  console.log("\n[7] Closing election, reading VoteCast events from Besu & tallying...");
  await (await electionManager.connect(admin).closeVotingNow(electionId)).wait();

  const [, statusClosed] = await electionManager.getElection(electionId);
  assert.equal(statusClosed, 3n, "Expected CLOSED (3)");

  const events = await votingContract.queryFilter(
    votingContract.filters.VoteCast(electionId),
    createReceipt!.blockNumber,
    "latest"
  );
  assert.equal(events.length, 2, "Expected 2 VoteCast logs from Besu RPC");

  const counts: Record<string, bigint> = { "1": 0n, "2": 0n };
  for (const ev of events) {
    const decrypted = await decryptBallot(
      {
        version: Number(ev.args.version) as 1,
        electionId: electionId.toString(),
        keyId: ev.args.keyId,
        iv: ev.args.iv,
        wrappedKey: ev.args.wrappedKey,
        ciphertext: ev.args.ciphertext,
      },
      privateKey
    );
    counts[decrypted.candidateId] += 1n;
  }
  assert.equal(counts["1"], 1n);
  assert.equal(counts["2"], 1n);

  const auditHash = ethers.keccak256(
    ethers.toUtf8Bytes(
      JSON.stringify({ electionId: electionId.toString(), counts: { "1": 1, "2": 1 } })
    )
  );

  const publishTx = await resultsRegistry
    .connect(relayer)
    .publishResults(electionId, [1n, 2n], [counts["1"], counts["2"]], 0n, auditHash);
  const publishReceipt = await publishTx.wait();

  const stored = await resultsRegistry.getResults(electionId);
  assert.equal(stored.published, true);
  assert.equal(stored.totalBallots, 2n);
  assert.equal(stored.auditHash, auditHash);

  const [, statusFinalized] = await electionManager.getElection(electionId);
  assert.equal(statusFinalized, 4n, "Expected FINALIZED (4)");
  console.log(
    `  PASS: Results published on Besu block=#${publishReceipt!.blockNumber} -> Candidate 1: ${counts["1"]}, Candidate 2: ${counts["2"]}, status=FINALIZED`
  );

  console.log("\n=== LIVE BESU E2E INTEGRATION TEST PASSED (0 MOCKS) ===");
  if (typeof (provider as any).destroy === "function") {
    (provider as any).destroy();
  }
  process.exit(0);
}

main().catch((error) => {
  console.error("LIVE BESU E2E FAILED:", error);
  process.exitCode = 1;
});
