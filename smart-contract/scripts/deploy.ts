import { ethers, network } from "hardhat";
import * as fs from "fs";
import * as path from "path";
import { exportContractAbis } from "./export-abi";

async function main() {
  const signers = await ethers.getSigners();
  const deployer = signers[0];
  const defaultRelayer = signers[1] ?? deployer;
  const defaultOracle = signers[2] ?? deployer;

  const adminAddress = process.env.ADMIN_ADDRESS || deployer.address;
  const relayerAddress = process.env.RELAYER_ADDRESS || defaultRelayer.address;
  const tallyAddress = process.env.TALLY_ADDRESS || relayerAddress;
  const oracleAddress = process.env.ORACLE_ADDRESS || defaultOracle.address;

  const { chainId } = await ethers.provider.getNetwork();
  console.log(
    `Deploying ZKVote contracts to "${network.name}" (chainId: ${chainId})`
  );
  console.log("Deployer:", deployer.address);
  console.log(
    "Roles -> Admin:",
    adminAddress,
    "| Oracle:",
    oracleAddress,
    "| Relayer/Tally:",
    tallyAddress
  );

  // 1. Deploy PoseidonT3 library (required by Semaphore v4 LeanIMT)
  const PoseidonT3 = await ethers.getContractFactory("PoseidonT3");
  const poseidonT3 = await PoseidonT3.deploy();
  await poseidonT3.waitForDeployment();
  const poseidonAddress = await poseidonT3.getAddress();
  console.log("PoseidonT3 deployed to:       ", poseidonAddress);

  // 2. Deploy SemaphoreVerifier (Groth16 BN254 verifier)
  const SemaphoreVerifier = await ethers.getContractFactory("SemaphoreVerifier");
  const semaphoreVerifier = await SemaphoreVerifier.deploy();
  await semaphoreVerifier.waitForDeployment();
  const verifierAddress = await semaphoreVerifier.getAddress();
  console.log("SemaphoreVerifier deployed to:", verifierAddress);

  // 3. Deploy Semaphore (official on-chain group & Merkle tree manager)
  const Semaphore = await ethers.getContractFactory("Semaphore", {
    libraries: {
      PoseidonT3: poseidonAddress,
    },
  });
  const semaphore = await Semaphore.deploy(verifierAddress);
  await semaphore.waitForDeployment();
  const semaphoreAddress = await semaphore.getAddress();
  console.log("Semaphore deployed to:        ", semaphoreAddress);

  // 4. Deploy ElectionManager (linked with Semaphore + Oracle group admin)
  const ElectionManager = await ethers.getContractFactory("ElectionManager");
  const electionManager = await ElectionManager.deploy(
    adminAddress,
    oracleAddress,
    semaphoreAddress
  );
  await electionManager.waitForDeployment();
  const electionManagerAddress = await electionManager.getAddress();
  console.log("ElectionManager deployed to:  ", electionManagerAddress);

  // 5. Deploy VotingContract
  const VotingContract = await ethers.getContractFactory("VotingContract");
  const votingContract = await VotingContract.deploy(
    electionManagerAddress,
    verifierAddress
  );
  await votingContract.waitForDeployment();
  const votingContractAddress = await votingContract.getAddress();
  console.log("VotingContract deployed to:   ", votingContractAddress);

  // 6. Deploy ResultsRegistry
  const ResultsRegistry = await ethers.getContractFactory("ResultsRegistry");
  const resultsRegistry = await ResultsRegistry.deploy(
    adminAddress,
    tallyAddress,
    electionManagerAddress,
    votingContractAddress
  );
  await resultsRegistry.waitForDeployment();
  const resultsRegistryAddress = await resultsRegistry.getAddress();
  console.log("ResultsRegistry deployed to:  ", resultsRegistryAddress);

  // 7. Wire cross-contract roles
  const RESULTS_ROLE = await electionManager.RESULTS_ROLE();
  if (adminAddress.toLowerCase() === deployer.address.toLowerCase()) {
    const grantResultsTx = await electionManager.grantRole(
      RESULTS_ROLE,
      resultsRegistryAddress
    );
    await grantResultsTx.wait();
    console.log("Granted RESULTS_ROLE on ElectionManager to ResultsRegistry");

    // Also allow admin to publish results in addition to tallyAddress if distinct
    if (tallyAddress.toLowerCase() !== adminAddress.toLowerCase()) {
      const TALLY_ROLE = await resultsRegistry.TALLY_ROLE();
      const grantAdminTallyTx = await resultsRegistry.grantRole(
        TALLY_ROLE,
        adminAddress
      );
      await grantAdminTallyTx.wait();
      console.log("Granted TALLY_ROLE on ResultsRegistry to Admin as well");
    }
  } else {
    console.log(
      `NOTE: Admin (${adminAddress}) differs from deployer (${deployer.address}). ` +
        `Admin must manually call electionManager.grantRole(RESULTS_ROLE, "${resultsRegistryAddress}").`
    );
  }

  // 8. Export compiled ABIs to packages/contracts/
  const abiDir = exportContractAbis();
  console.log("Exported compiled ABIs to:    ", abiDir);

  // 9. Save deployment manifest for backend / oracle / frontend
  const deploymentsDir = path.join(__dirname, "..", "deployments");
  fs.mkdirSync(deploymentsDir, { recursive: true });

  const manifest = {
    network: network.name,
    chainId: Number(chainId),
    deployedAt: new Date().toISOString(),
    deployer: deployer.address,
    roles: {
      admin: adminAddress,
      oracle: oracleAddress,
      relayer: relayerAddress,
      tally: tallyAddress,
    },
    contracts: {
      PoseidonT3: poseidonAddress,
      SemaphoreVerifier: verifierAddress,
      Semaphore: semaphoreAddress,
      ElectionManager: electionManagerAddress,
      VotingContract: votingContractAddress,
      ResultsRegistry: resultsRegistryAddress,
    },
  };

  const outPath = path.join(deploymentsDir, `${network.name}.json`);
  fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2) + "\n");
  console.log("Saved deployment manifest to: ", outPath);

  console.log("\n--- Env Snippet for backend/.env & oracle/.env ---");
  console.log(`CHAIN_ID=${Number(chainId)}`);
  console.log(`ELECTION_MANAGER_ADDRESS=${electionManagerAddress}`);
  console.log(`VOTING_CONTRACT_ADDRESS=${votingContractAddress}`);
  console.log(`RESULTS_REGISTRY_ADDRESS=${resultsRegistryAddress}`);
  console.log(`SEMAPHORE_CONTRACT_ADDRESS=${semaphoreAddress}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
