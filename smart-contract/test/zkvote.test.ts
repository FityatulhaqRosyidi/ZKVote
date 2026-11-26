import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";
import { Identity, Group, generateProof } from "@semaphore-protocol/core";
import { webcrypto } from "node:crypto";

const SNARK_FIELD =
  21888242871839275222246405745257275088696311157297823662689037894645226208583n;

const EffectiveStatus = {
  Draft: 0n,
  Scheduled: 1n,
  Voting: 2n,
  Closed: 3n,
  Tallied: 4n,
} as const;

type BallotEnvelope = {
  version: number;
  keyId: string;
  iv: string;
  wrappedKey: string;
  ciphertext: string;
};

// --- Crypto helpers mirroring packages/crypto/ballot-format.ts & backend/src/tally/tally.ts ---

const abiCoder = ethers.AbiCoder.defaultAbiCoder();

function computeOffchainScope(
  chainId: bigint,
  votingContract: string,
  electionId: bigint
): bigint {
  const encoded = abiCoder.encode(
    ["string", "uint256", "address", "uint256"],
    ["EVOTING_SCOPE_V1", chainId, ethers.getAddress(votingContract), electionId]
  );
  return BigInt(ethers.keccak256(encoded)) % SNARK_FIELD;
}

function computePublicKeyId(publicKey: JsonWebKey): string {
  return ethers.keccak256(ethers.toUtf8Bytes(`${publicKey.n}:${publicKey.e}`));
}

function computeBallotAAD(electionId: bigint, keyId: string): Uint8Array {
  const encoded = abiCoder.encode(
    ["string", "uint256", "bytes32"],
    ["EVOTING_BALLOT_V1", electionId, keyId]
  );
  return ethers.getBytes(ethers.keccak256(encoded));
}

function computeBallotMessage(electionId: bigint, ballot: BallotEnvelope): bigint {
  const encoded = abiCoder.encode(
    ["uint256", "bytes32", "bytes", "bytes", "bytes"],
    [electionId, ballot.keyId, ballot.iv, ballot.wrappedKey, ballot.ciphertext]
  );
  return BigInt(ethers.keccak256(encoded)) % SNARK_FIELD;
}

async function generateElectionKeyPair() {
  const keyPair = await webcrypto.subtle.generateKey(
    {
      name: "RSA-OAEP",
      modulusLength: 3072,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["wrapKey", "unwrapKey"]
  );
  return {
    publicKey: await webcrypto.subtle.exportKey("jwk", keyPair.publicKey),
    privateKey: await webcrypto.subtle.exportKey("jwk", keyPair.privateKey),
  };
}

async function encryptBallot(
  electionId: bigint,
  candidateId: string,
  electionPublicKey: JsonWebKey
): Promise<BallotEnvelope> {
  const keyId = computePublicKeyId(electionPublicKey);
  const rsaPublicKey = await webcrypto.subtle.importKey(
    "jwk",
    electionPublicKey,
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["wrapKey"]
  );

  const aesKey = await webcrypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt"]
  );

  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const wrappedKey = new Uint8Array(
    await webcrypto.subtle.wrapKey("raw", aesKey, rsaPublicKey, "RSA-OAEP")
  );

  const plaintext = new TextEncoder().encode(
    JSON.stringify({ electionId: electionId.toString(), candidateId })
  );
  const ciphertext = new Uint8Array(
    await webcrypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv,
        additionalData: computeBallotAAD(electionId, keyId),
      },
      aesKey,
      plaintext
    )
  );

  return {
    version: 1,
    keyId,
    iv: ethers.hexlify(iv),
    wrappedKey: ethers.hexlify(wrappedKey),
    ciphertext: ethers.hexlify(ciphertext),
  };
}

async function decryptBallot(
  electionId: bigint,
  ballot: BallotEnvelope,
  electionPrivateKey: JsonWebKey
): Promise<{ electionId: string; candidateId: string }> {
  const rsaPrivateKey = await webcrypto.subtle.importKey(
    "jwk",
    electionPrivateKey,
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["unwrapKey"]
  );

  const aesKey = await webcrypto.subtle.unwrapKey(
    "raw",
    ethers.getBytes(ballot.wrappedKey),
    rsaPrivateKey,
    "RSA-OAEP",
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"]
  );

  const plaintext = await webcrypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: ethers.getBytes(ballot.iv),
      additionalData: computeBallotAAD(electionId, ballot.keyId),
    },
    aesKey,
    ethers.getBytes(ballot.ciphertext)
  );

  return JSON.parse(new TextDecoder().decode(plaintext));
}

async function buildSignedVote(
  voter: Identity,
  group: Group,
  chainId: bigint,
  votingContractAddress: string,
  electionId: bigint,
  candidateId: string,
  publicKey: JsonWebKey
) {
  const ballot = await encryptBallot(electionId, candidateId, publicKey);
  const message = computeBallotMessage(electionId, ballot);
  const scope = computeOffchainScope(chainId, votingContractAddress, electionId);
  const proof = await generateProof(voter, group, message, scope);

  return {
    ballot,
    proof: {
      merkleTreeDepth: BigInt(proof.merkleTreeDepth),
      merkleTreeRoot: BigInt(proof.merkleTreeRoot),
      nullifier: BigInt(proof.nullifier),
      message: BigInt(proof.message),
      scope: BigInt(proof.scope),
      points: proof.points.map((p) => BigInt(p)) as [
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint
      ],
    },
  };
}

// --- Test Suite ---

describe("ZKVote Smart Contracts", function () {
  async function deployFixture() {
    const [admin, oracle, tallyAuthority, relayer, stranger] =
      await ethers.getSigners();

    const SemaphoreVerifier = await ethers.getContractFactory("SemaphoreVerifier");
    const semaphoreVerifier = await SemaphoreVerifier.deploy();
    await semaphoreVerifier.waitForDeployment();

    const ElectionManager = await ethers.getContractFactory("ElectionManager");
    const electionManager = await ElectionManager.deploy(
      admin.address,
      oracle.address
    );
    await electionManager.waitForDeployment();

    const VotingContract = await ethers.getContractFactory("VotingContract");
    const votingContract = await VotingContract.deploy(
      await electionManager.getAddress(),
      await semaphoreVerifier.getAddress()
    );
    await votingContract.waitForDeployment();

    const ResultsRegistry = await ethers.getContractFactory("ResultsRegistry");
    const resultsRegistry = await ResultsRegistry.deploy(
      admin.address,
      tallyAuthority.address,
      await electionManager.getAddress(),
      await votingContract.getAddress()
    );
    await resultsRegistry.waitForDeployment();

    // Wire RESULTS_ROLE on ElectionManager -> ResultsRegistry
    const RESULTS_ROLE = await electionManager.RESULTS_ROLE();
    await electionManager
      .connect(admin)
      .grantRole(RESULTS_ROLE, await resultsRegistry.getAddress());

    // Build 4 Semaphore voters and election RSA keypair
    const voters = [
      new Identity("voter-1"),
      new Identity("voter-2"),
      new Identity("voter-3"),
      new Identity("voter-4"),
    ];
    const group = new Group(voters.map((v) => v.commitment));
    const { publicKey, privateKey } = await generateElectionKeyPair();
    const keyId = computePublicKeyId(publicKey);
    const { chainId } = await ethers.provider.getNetwork();

    return {
      admin,
      oracle,
      tallyAuthority,
      relayer,
      stranger,
      semaphoreVerifier,
      electionManager,
      votingContract,
      resultsRegistry,
      voters,
      group,
      publicKey,
      privateKey,
      keyId,
      chainId,
    };
  }

  describe("ElectionManager", function () {
    it("enforces roles and input validation during Draft setup", async function () {
      const { admin, oracle, stranger, electionManager, keyId, group } =
        await loadFixture(deployFixture);

      const now = await time.latest();
      const startTime = BigInt(now + 60);
      const endTime = BigInt(now + 3600);

      // Stranger cannot create election
      await expect(
        electionManager
          .connect(stranger)
          .createElection(keyId, startTime, endTime)
      ).to.be.revertedWithCustomError(
        electionManager,
        "AccessControlUnauthorizedAccount"
      );

      // Reject zero keyId
      await expect(
        electionManager
          .connect(admin)
          .createElection(ethers.ZeroHash, startTime, endTime)
      ).to.be.revertedWithCustomError(electionManager, "MissingKeyId");

      // Reject endTime <= startTime
      await expect(
        electionManager.connect(admin).createElection(keyId, endTime, startTime)
      ).to.be.revertedWithCustomError(electionManager, "InvalidTimeRange");

      // Reject endTime in the past
      await expect(
        electionManager.connect(admin).createElection(keyId, 100n, 200n)
      ).to.be.revertedWithCustomError(electionManager, "InvalidTimeRange");

      // Admin creates election #1
      await expect(
        electionManager.connect(admin).createElection(keyId, startTime, endTime)
      )
        .to.emit(electionManager, "ElectionCreated")
        .withArgs(1n);

      expect(await electionManager.getEffectiveStatus(1n)).to.equal(
        EffectiveStatus.Draft
      );

      // Cannot finalize without merkleRoot
      await expect(
        electionManager.connect(admin).finalizeElection(1n)
      ).to.be.revertedWithCustomError(electionManager, "MissingMerkleRoot");

      // Non-oracle cannot set merkleRoot
      await expect(
        electionManager
          .connect(admin)
          .setMerkleRoot(1n, group.root, BigInt(group.depth))
      ).to.be.revertedWithCustomError(
        electionManager,
        "AccessControlUnauthorizedAccount"
      );

      // Invalid depth rejected
      await expect(
        electionManager.connect(oracle).setMerkleRoot(1n, group.root, 0n)
      ).to.be.revertedWithCustomError(electionManager, "InvalidMerkleTreeDepth");

      // Oracle sets merkleRoot in Draft, and can still update before finalize
      await expect(
        electionManager
          .connect(oracle)
          .setMerkleRoot(1n, group.root, BigInt(group.depth))
      )
        .to.emit(electionManager, "MerkleRootUpdated")
        .withArgs(1n, group.root, BigInt(group.depth));

      // Admin finalizes -> merkleRoot is now frozen forever!
      await expect(electionManager.connect(admin).finalizeElection(1n))
        .to.emit(electionManager, "ElectionFinalized")
        .withArgs(1n);

      await expect(
        electionManager
          .connect(oracle)
          .setMerkleRoot(1n, group.root, BigInt(group.depth))
      ).to.be.revertedWithCustomError(electionManager, "InvalidStatus");
    });

    it("supports autonomous start/end by timestamp", async function () {
      const { admin, oracle, electionManager, keyId, group } =
        await loadFixture(deployFixture);

      const now = await time.latest();
      const startTime = BigInt(now + 100);
      const endTime = BigInt(now + 500);

      await electionManager.connect(admin).createElection(keyId, startTime, endTime);
      await electionManager
        .connect(oracle)
        .setMerkleRoot(1n, group.root, BigInt(group.depth));
      await electionManager.connect(admin).finalizeElection(1n);

      // Before startTime -> Scheduled
      expect(await electionManager.getEffectiveStatus(1n)).to.equal(
        EffectiveStatus.Scheduled
      );
      expect(await electionManager.isVotingOpen(1n)).to.equal(false);

      // At startTime -> Voting automatically opens
      await time.increaseTo(startTime);
      expect(await electionManager.getEffectiveStatus(1n)).to.equal(
        EffectiveStatus.Voting
      );
      expect(await electionManager.isVotingOpen(1n)).to.equal(true);

      // At endTime -> Voting automatically closes
      await time.increaseTo(endTime);
      expect(await electionManager.getEffectiveStatus(1n)).to.equal(
        EffectiveStatus.Closed
      );
      expect(await electionManager.isVotingOpen(1n)).to.equal(false);

      // Cannot manually close an already auto-closed election
      await expect(
        electionManager.connect(admin).closeVotingNow(1n)
      ).to.be.revertedWithCustomError(electionManager, "InvalidStatus");
    });

    it("supports manual openVotingNow and closeVotingNow overrides", async function () {
      const { admin, oracle, electionManager, keyId, group } =
        await loadFixture(deployFixture);

      const now = await time.latest();
      const startTime = BigInt(now + 1000);
      const endTime = BigInt(now + 5000);

      await electionManager.connect(admin).createElection(keyId, startTime, endTime);
      await electionManager
        .connect(oracle)
        .setMerkleRoot(1n, group.root, BigInt(group.depth));
      await electionManager.connect(admin).finalizeElection(1n);

      expect(await electionManager.getEffectiveStatus(1n)).to.equal(
        EffectiveStatus.Scheduled
      );

      // Open early
      await expect(electionManager.connect(admin).openVotingNow(1n)).to.emit(
        electionManager,
        "VotingOpenedEarly"
      );
      expect(await electionManager.isVotingOpen(1n)).to.equal(true);

      // Close early
      await expect(electionManager.connect(admin).closeVotingNow(1n))
        .to.emit(electionManager, "VotingClosedEarly")
        .withArgs(1n);
      expect(await electionManager.getEffectiveStatus(1n)).to.equal(
        EffectiveStatus.Closed
      );
      expect(await electionManager.isVotingOpen(1n)).to.equal(false);
    });
  });

  describe("VotingContract (Real Semaphore v4 Groth16 Proofs)", function () {
    async function openElectionFixture() {
      const base = await loadFixture(deployFixture);
      const now = await time.latest();
      const startTime = BigInt(now + 10);
      const endTime = BigInt(now + 3600);

      await base.electionManager
        .connect(base.admin)
        .createElection(base.keyId, startTime, endTime);
      await base.electionManager
        .connect(base.oracle)
        .setMerkleRoot(1n, base.group.root, BigInt(base.group.depth));
      await base.electionManager.connect(base.admin).finalizeElection(1n);
      await base.electionManager.connect(base.admin).openVotingNow(1n);

      return { ...base, electionId: 1n, startTime, endTime };
    }

    it("matches off-chain electionScope() with on-chain computeScope()", async function () {
      const { votingContract, chainId, electionId } =
        await openElectionFixture();

      const onchainScope = await votingContract.computeScope(electionId);
      const offchainScope = computeOffchainScope(
        chainId,
        await votingContract.getAddress(),
        electionId
      );

      expect(onchainScope).to.equal(offchainScope);
    });

    it("accepts a valid encrypted ballot + ZK proof and prevents double voting", async function () {
      const {
        relayer,
        votingContract,
        voters,
        group,
        publicKey,
        chainId,
        electionId,
      } = await openElectionFixture();

      const votingAddress = await votingContract.getAddress();
      const vote1 = await buildSignedVote(
        voters[0],
        group,
        chainId,
        votingAddress,
        electionId,
        "1",
        publicKey
      );

      // Relayer submits voter 0's anonymous vote
      await expect(
        votingContract
          .connect(relayer)
          .castVote(electionId, vote1.ballot, vote1.proof)
      )
        .to.emit(votingContract, "VoteCast")
        .withArgs(
          electionId,
          vote1.proof.nullifier,
          ethers.keccak256(
            abiCoder.encode(
              ["uint256", "bytes32", "bytes", "bytes", "bytes"],
              [
                electionId,
                vote1.ballot.keyId,
                vote1.ballot.iv,
                vote1.ballot.wrappedKey,
                vote1.ballot.ciphertext,
              ]
            )
          ),
          vote1.ballot.version,
          vote1.ballot.keyId,
          vote1.ballot.iv,
          vote1.ballot.wrappedKey,
          vote1.ballot.ciphertext
        );

      expect(await votingContract.ballotCount(electionId)).to.equal(1n);
      expect(
        await votingContract.usedNullifiers(electionId, vote1.proof.nullifier)
      ).to.equal(true);

      // Same voter tries to vote again (even for a different candidate) -> rejected!
      const vote2 = await buildSignedVote(
        voters[0],
        group,
        chainId,
        votingAddress,
        electionId,
        "2",
        publicKey
      );
      expect(vote2.proof.nullifier).to.equal(vote1.proof.nullifier);

      await expect(
        votingContract
          .connect(relayer)
          .castVote(electionId, vote2.ballot, vote2.proof)
      ).to.be.revertedWithCustomError(votingContract, "DoubleVotingDetected");
    });

    it("rejects tampered ciphertext, wrong keyId, wrong root, wrong scope, and invalid proof", async function () {
      const {
        relayer,
        votingContract,
        voters,
        group,
        publicKey,
        chainId,
        electionId,
      } = await openElectionFixture();

      const votingAddress = await votingContract.getAddress();
      const valid = await buildSignedVote(
        voters[0],
        group,
        chainId,
        votingAddress,
        electionId,
        "1",
        publicKey
      );

      // 1. Tampered ciphertext -> BallotMessageMismatch
      const lastChar = valid.ballot.ciphertext.slice(-1);
      const tamperedCiphertext =
        valid.ballot.ciphertext.slice(0, -1) + (lastChar === "0" ? "1" : "0");
      await expect(
        votingContract
          .connect(relayer)
          .castVote(
            electionId,
            { ...valid.ballot, ciphertext: tamperedCiphertext },
            valid.proof
          )
      ).to.be.revertedWithCustomError(votingContract, "BallotMessageMismatch");

      // 2. Unsupported ballot version -> UnsupportedBallotVersion
      await expect(
        votingContract
          .connect(relayer)
          .castVote(electionId, { ...valid.ballot, version: 2 }, valid.proof)
      ).to.be.revertedWithCustomError(
        votingContract,
        "UnsupportedBallotVersion"
      );

      // 3. Wrong encryption keyId -> WrongEncryptionKey
      await expect(
        votingContract
          .connect(relayer)
          .castVote(
            electionId,
            { ...valid.ballot, keyId: ethers.ZeroHash },
            valid.proof
          )
      ).to.be.revertedWithCustomError(votingContract, "WrongEncryptionKey");

      // 4. Wrong Merkle root -> InvalidMerkleRoot
      await expect(
        votingContract
          .connect(relayer)
          .castVote(
            electionId,
            valid.ballot,
            { ...valid.proof, merkleTreeRoot: valid.proof.merkleTreeRoot + 1n }
          )
      ).to.be.revertedWithCustomError(votingContract, "InvalidMerkleRoot");

      // 5. Wrong scope -> InvalidScope
      await expect(
        votingContract
          .connect(relayer)
          .castVote(
            electionId,
            valid.ballot,
            { ...valid.proof, scope: valid.proof.scope + 1n }
          )
      ).to.be.revertedWithCustomError(votingContract, "InvalidScope");

      // 6. Corrupted Groth16 proof points -> InvalidProof
      const badPoints = [...valid.proof.points] as typeof valid.proof.points;
      badPoints[0] = badPoints[0] + 1n;
      await expect(
        votingContract
          .connect(relayer)
          .castVote(electionId, valid.ballot, {
            ...valid.proof,
            points: badPoints,
          })
      ).to.be.revertedWithCustomError(votingContract, "InvalidProof");
    });

    it("rejects voting when election is closed and allows same identity in a second election", async function () {
      const {
        admin,
        oracle,
        relayer,
        electionManager,
        votingContract,
        voters,
        group,
        publicKey,
        keyId,
        chainId,
        electionId,
      } = await openElectionFixture();

      const votingAddress = await votingContract.getAddress();

      // Voter 0 votes in Election #1
      const voteE1 = await buildSignedVote(
        voters[0],
        group,
        chainId,
        votingAddress,
        electionId,
        "1",
        publicKey
      );
      await votingContract
        .connect(relayer)
        .castVote(electionId, voteE1.ballot, voteE1.proof);

      // Close Election #1 -> Voter 1 can no longer vote
      await electionManager.connect(admin).closeVotingNow(electionId);
      const lateVote = await buildSignedVote(
        voters[1],
        group,
        chainId,
        votingAddress,
        electionId,
        "2",
        publicKey
      );
      await expect(
        votingContract
          .connect(relayer)
          .castVote(electionId, lateVote.ballot, lateVote.proof)
      ).to.be.revertedWithCustomError(votingContract, "ElectionNotOpen");

      // Create & open Election #2 -> same voter 0 CAN vote in Election #2!
      const now = await time.latest();
      await electionManager
        .connect(admin)
        .createElection(keyId, BigInt(now + 10), BigInt(now + 3600));
      await electionManager
        .connect(oracle)
        .setMerkleRoot(2n, group.root, BigInt(group.depth));
      await electionManager.connect(admin).finalizeElection(2n);
      await electionManager.connect(admin).openVotingNow(2n);

      const voteE2 = await buildSignedVote(
        voters[0],
        group,
        chainId,
        votingAddress,
        2n,
        "2",
        publicKey
      );
      expect(voteE2.proof.nullifier).to.not.equal(voteE1.proof.nullifier);

      await expect(
        votingContract.connect(relayer).castVote(2n, voteE2.ballot, voteE2.proof)
      ).to.emit(votingContract, "VoteCast");
    });
  });

  describe("ResultsRegistry & End-to-End Decryption Tally", function () {
    it("tallies on-chain VoteCast events off-chain and publishes immutable results", async function () {
      const {
        admin,
        oracle,
        tallyAuthority,
        relayer,
        stranger,
        electionManager,
        votingContract,
        resultsRegistry,
        voters,
        group,
        publicKey,
        privateKey,
        keyId,
        chainId,
      } = await loadFixture(deployFixture);

      // 1. Setup & open election #1
      const now = await time.latest();
      await electionManager
        .connect(admin)
        .createElection(keyId, BigInt(now + 10), BigInt(now + 3600));
      await electionManager
        .connect(oracle)
        .setMerkleRoot(1n, group.root, BigInt(group.depth));
      await electionManager.connect(admin).finalizeElection(1n);
      await electionManager.connect(admin).openVotingNow(1n);

      const votingAddress = await votingContract.getAddress();

      // 2. Two eligible voters cast encrypted anonymous votes (Candidate 1 & Candidate 2)
      const voteA = await buildSignedVote(
        voters[0],
        group,
        chainId,
        votingAddress,
        1n,
        "1",
        publicKey
      );
      const voteB = await buildSignedVote(
        voters[1],
        group,
        chainId,
        votingAddress,
        1n,
        "2",
        publicKey
      );
      await votingContract.connect(relayer).castVote(1n, voteA.ballot, voteA.proof);
      await votingContract.connect(relayer).castVote(1n, voteB.ballot, voteB.proof);

      const auditHash = ethers.keccak256(ethers.toUtf8Bytes("tally-audit-v1"));

      // Cannot publish while election is still open
      await expect(
        resultsRegistry
          .connect(tallyAuthority)
          .publishResults(1n, [1n, 2n], [1n, 1n], 0n, auditHash)
      ).to.be.revertedWithCustomError(resultsRegistry, "ElectionNotClosed");

      // 3. Close election
      await electionManager.connect(admin).closeVotingNow(1n);

      // Non-tally role rejected
      await expect(
        resultsRegistry
          .connect(stranger)
          .publishResults(1n, [1n, 2n], [1n, 1n], 0n, auditHash)
      ).to.be.revertedWithCustomError(
        resultsRegistry,
        "AccessControlUnauthorizedAccount"
      );

      // Unsorted / duplicate candidateIds rejected
      await expect(
        resultsRegistry
          .connect(tallyAuthority)
          .publishResults(1n, [2n, 1n], [1n, 1n], 0n, auditHash)
      ).to.be.revertedWithCustomError(
        resultsRegistry,
        "DuplicateOrUnsortedCandidateId"
      );

      // Mismatched ballot count rejected (cannot drop or invent ballots!)
      await expect(
        resultsRegistry
          .connect(tallyAuthority)
          .publishResults(1n, [1n, 2n], [1n, 0n], 0n, auditHash)
      ).to.be.revertedWithCustomError(resultsRegistry, "BallotCountMismatch");

      // 4. Read encrypted ballots directly from on-chain VoteCast logs and decrypt!
      const events = await votingContract.queryFilter(
        votingContract.filters.VoteCast(1n)
      );
      expect(events.length).to.equal(2);

      const counts: Record<string, bigint> = { "1": 0n, "2": 0n };
      for (const ev of events) {
        const decrypted = await decryptBallot(
          1n,
          {
            version: Number(ev.args.version),
            keyId: ev.args.keyId,
            iv: ev.args.iv,
            wrappedKey: ev.args.wrappedKey,
            ciphertext: ev.args.ciphertext,
          },
          privateKey
        );
        counts[decrypted.candidateId] += 1n;
      }

      expect(counts["1"]).to.equal(1n);
      expect(counts["2"]).to.equal(1n);

      // 5. Publish official tally on-chain
      await expect(
        resultsRegistry
          .connect(tallyAuthority)
          .publishResults(1n, [1n, 2n], [counts["1"], counts["2"]], 0n, auditHash)
      ).to.emit(resultsRegistry, "ResultsPublished");

      // Verify stored results + ElectionManager status transitioned to Tallied
      const stored = await resultsRegistry.getResults(1n);
      expect(stored.published).to.equal(true);
      expect(stored.totalBallots).to.equal(2n);
      expect(stored.invalidBallots).to.equal(0n);
      expect(stored.auditHash).to.equal(auditHash);
      expect(await resultsRegistry.candidateVotes(1n, 1n)).to.equal(1n);
      expect(await resultsRegistry.candidateVotes(1n, 2n)).to.equal(1n);
      expect(await electionManager.getEffectiveStatus(1n)).to.equal(
        EffectiveStatus.Tallied
      );

      // Immutable: cannot publish twice
      await expect(
        resultsRegistry
          .connect(tallyAuthority)
          .publishResults(1n, [1n, 2n], [1n, 1n], 0n, auditHash)
      ).to.be.revertedWithCustomError(resultsRegistry, "ElectionNotClosed");
    });
  });
});
