import { ethers, network } from "hardhat";
import * as fs from "fs";
import * as path from "path";

async function main() {
  const [deployer] = await ethers.getSigners();
  const adminAddress = process.env.ADMIN_ADDRESS || deployer.address;
  const oracleAddress = process.env.ORACLE_ADDRESS || deployer.address;
  const tallyAddress = process.env.TALLY_ADDRESS || deployer.address;

  const { chainId } = await ethers.provider.getNetwork();
  console.log(`Deploying ZKVote contracts to "${network.name}" (chainId: ${chainId})`);
  console.log("Deployer:", deployer.address);
  console.log("Roles -> Admin:", adminAddress, "| Oracle:", oracleAddress, "| Tally:", tallyAddress);

  // 1. Deploy SemaphoreVerifier (Groth16 BN254 verifier)
  const SemaphoreVerifier = await ethers.getContractFactory("SemaphoreVerifier");
  const semaphoreVerifier = await SemaphoreVerifier.deploy();
  await semaphoreVerifier.waitForDeployment();
  const verifierAddress = await semaphoreVerifier.getAddress();
  console.log("SemaphoreVerifier deployed to:", verifierAddress);

  // 2. Deploy ElectionManager
  const ElectionManager = await ethers.getContractFactory("ElectionManager");
  const electionManager = await ElectionManager.deploy(adminAddress, oracleAddress);
  await electionManager.waitForDeployment();
  const electionManagerAddress = await electionManager.getAddress();
  console.log("ElectionManager deployed to:  ", electionManagerAddress);

  // 3. Deploy VotingContract
  const VotingContract = await ethers.getContractFactory("VotingContract");
  const votingContract = await VotingContract.deploy(electionManagerAddress, verifierAddress);
  await votingContract.waitForDeployment();
  const votingContractAddress = await votingContract.getAddress();
  console.log("VotingContract deployed to:   ", votingContractAddress);

  // 4. Deploy ResultsRegistry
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

  // 5. Grant RESULTS_ROLE on ElectionManager to ResultsRegistry
  const RESULTS_ROLE = await electionManager.RESULTS_ROLE();
  if (adminAddress.toLowerCase() === deployer.address.toLowerCase()) {
    const grantRoleTx = await electionManager.grantRole(RESULTS_ROLE, resultsRegistryAddress);
    await grantRoleTx.wait();
    console.log("Granted RESULTS_ROLE on ElectionManager to ResultsRegistry");
  } else {
    console.log(
      `NOTE: Admin (${adminAddress}) differs from deployer (${deployer.address}). ` +
        `Admin must manually call electionManager.grantRole(RESULTS_ROLE, "${resultsRegistryAddress}").`
    );
  }

  // 6. Save deployment manifest for backend/frontend/oracle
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
      tally: tallyAddress,
    },
    contracts: {
      SemaphoreVerifier: verifierAddress,
      ElectionManager: electionManagerAddress,
      VotingContract: votingContractAddress,
      ResultsRegistry: resultsRegistryAddress,
    },
  };

  const outPath = path.join(deploymentsDir, `${network.name}.json`);
  fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2) + "\n");
  console.log("Saved deployment manifest to:", outPath);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
