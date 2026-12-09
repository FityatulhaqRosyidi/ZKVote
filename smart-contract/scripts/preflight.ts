import { ethers, network } from "hardhat";
import * as fs from "fs";
import * as path from "path";

interface DeploymentManifest {
  network: string;
  chainId: number;
  roles: {
    admin: string;
    oracle: string;
    relayer: string;
    tally: string;
  };
  contracts: {
    PoseidonT3: string;
    SemaphoreVerifier: string;
    Semaphore: string;
    ElectionManager: string;
    VotingContract: string;
    ResultsRegistry: string;
  };
}

function assertCheck(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(`PREFLIGHT FAILED: ${message}`);
  }
  console.log(`  [PASS] ${message}`);
}

async function main() {
  console.log(`=== ZKVote Blockchain Preflight Check (network: ${network.name}) ===`);

  const manifestPath = path.join(
    __dirname,
    "..",
    "deployments",
    `${network.name}.json`
  );
  assertCheck(
    fs.existsSync(manifestPath),
    `Deployment manifest exists at ${manifestPath}`
  );
  const manifest: DeploymentManifest = JSON.parse(
    fs.readFileSync(manifestPath, "utf8")
  );

  // 1. Chain ID & RPC health
  const net = await ethers.provider.getNetwork();
  const expectedChainId = BigInt(process.env.CHAIN_ID || 20261112);
  if (network.name === "besu") {
    assertCheck(
      net.chainId === expectedChainId,
      `Chain ID matches Besu genesis (${net.chainId} == ${expectedChainId})`
    );
  }
  assertCheck(
    Number(net.chainId) === manifest.chainId,
    `Chain ID matches deployment manifest (${net.chainId})`
  );

  const blockNumber = await ethers.provider.getBlockNumber();
  assertCheck(blockNumber >= 0, `RPC responsive (current block #${blockNumber})`);

  // 2. Besu QBFT validator & peer health (skipped on local hardhat VM)
  if (network.name === "besu") {
    const peerCountHex: string = await ethers.provider.send("net_peerCount", []);
    const peerCount = parseInt(peerCountHex, 16);
    assertCheck(
      peerCount >= 2,
      `Besu P2P peer count healthy (${peerCount} peers connected)`
    );

    const validators: string[] = await ethers.provider.send(
      "qbft_getValidatorsByBlockNumber",
      ["latest"]
    );
    assertCheck(
      validators.length >= 4,
      `QBFT validator set has BFT quorum (${validators.length} validators)`
    );
  }

  // 3. Verify non-placeholder addresses & deployed bytecode
  const contractEntries = Object.entries(manifest.contracts);
  for (const [name, address] of contractEntries) {
    assertCheck(
      ethers.isAddress(address) &&
        !address.startsWith("0x000000000000000000000000000000000000000"),
      `${name} has valid non-placeholder address (${address})`
    );
    const code = await ethers.provider.getCode(address);
    assertCheck(
      code !== "0x" && code.length > 2,
      `${name} bytecode deployed on-chain (${(code.length - 2) / 2} bytes)`
    );
  }

  // 4. Verify cross-contract wiring & AccessControl roles
  const electionManager = await ethers.getContractAt(
    "ElectionManager",
    manifest.contracts.ElectionManager
  );
  const votingContract = await ethers.getContractAt(
    "VotingContract",
    manifest.contracts.VotingContract
  );
  const resultsRegistry = await ethers.getContractAt(
    "ResultsRegistry",
    manifest.contracts.ResultsRegistry
  );

  assertCheck(
    (await electionManager.semaphore()).toLowerCase() ===
      manifest.contracts.Semaphore.toLowerCase(),
    "ElectionManager.semaphore points to deployed Semaphore"
  );
  assertCheck(
    (await votingContract.electionManager()).toLowerCase() ===
      manifest.contracts.ElectionManager.toLowerCase(),
    "VotingContract.electionManager points to deployed ElectionManager"
  );
  assertCheck(
    (await votingContract.semaphoreVerifier()).toLowerCase() ===
      manifest.contracts.SemaphoreVerifier.toLowerCase(),
    "VotingContract.semaphoreVerifier points to deployed SemaphoreVerifier"
  );
  assertCheck(
    (await resultsRegistry.electionManager()).toLowerCase() ===
      manifest.contracts.ElectionManager.toLowerCase(),
    "ResultsRegistry.electionManager points to deployed ElectionManager"
  );
  assertCheck(
    (await resultsRegistry.votingContract()).toLowerCase() ===
      manifest.contracts.VotingContract.toLowerCase(),
    "ResultsRegistry.votingContract points to deployed VotingContract"
  );

  const ADMIN_ROLE = await electionManager.ADMIN_ROLE();
  const ORACLE_ROLE = await electionManager.ORACLE_ROLE();
  const RESULTS_ROLE = await electionManager.RESULTS_ROLE();
  const TALLY_ROLE = await resultsRegistry.TALLY_ROLE();

  assertCheck(
    await electionManager.hasRole(ADMIN_ROLE, manifest.roles.admin),
    `Admin (${manifest.roles.admin}) holds ADMIN_ROLE`
  );
  assertCheck(
    await electionManager.hasRole(ORACLE_ROLE, manifest.roles.oracle),
    `Oracle (${manifest.roles.oracle}) holds ORACLE_ROLE`
  );
  assertCheck(
    await electionManager.hasRole(RESULTS_ROLE, manifest.contracts.ResultsRegistry),
    "ResultsRegistry holds RESULTS_ROLE on ElectionManager"
  );
  assertCheck(
    await resultsRegistry.hasRole(TALLY_ROLE, manifest.roles.tally),
    `Tally authority (${manifest.roles.tally}) holds TALLY_ROLE`
  );

  // 5. Verify role accounts are funded
  for (const [role, addr] of Object.entries(manifest.roles)) {
    const balance = await ethers.provider.getBalance(addr);
    assertCheck(
      balance > 0n,
      `Account [${role}] (${addr}) has non-zero balance (${ethers.formatEther(balance)} ETH)`
    );
  }

  console.log("=== ALL PREFLIGHT CHECKS PASSED ===");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
