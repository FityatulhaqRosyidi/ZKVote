import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";
import { Identity, Group, generateProof } from "@semaphore-protocol/core";
import {
  ballotMessage,
  decryptBallot,
  electionScope,
  encryptBallot,
  generateElectionKeyPair,
  publicKeyId,
  toOnchainBallot,
} from "../scripts/lib/ballot-helpers";

const EffectiveStatus = {
  Draft: 0n,
  Registration: 1n,
  Voting: 2n,
  Closed: 3n,
  Finalized: 4n,
} as const;

const abiCoder = ethers.AbiCoder.defaultAbiCoder();

async function buildSignedVote(
  voter: Identity,
  group: Group,
  chainId: bigint,
  votingContractAddress: string,
  electionId: bigint,
  candidateId: string,
  publicKey: JsonWebKey
) {
  const offchainBallot = await encryptBallot(electionId, candidateId, publicKey);
  const message = ballotMessage(offchainBallot);
  const scope = electionScope({
    electionId,
    chainId,
    votingContract: votingContractAddress,
  });
  const proof = await generateProof(voter, group, message, scope);

  return {
    offchainBallot,
    ballot: toOnchainBallot(offchainBallot),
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

describe("ZKVote Smart Contracts (T01-T04)", function () {
  async function deployFixture() {
    const [admin, oracle, tallyAuthority, relayer, stranger] =
      await ethers.getSigners();

    const PoseidonT3 = await ethers.getContractFactory("PoseidonT3");
    const poseidonT3 = await PoseidonT3.deploy();
    await poseidonT3.waitForDeployment();

    const SemaphoreVerifier = await ethers.getContractFactory("SemaphoreVerifier");
    const semaphoreVerifier = await SemaphoreVerifier.deploy();
    await semaphoreVerifier.waitForDeployment();

    const Semaphore = await ethers.getContractFactory("Semaphore", {
      libraries: {
        PoseidonT3: await poseidonT3.getAddress(),
      },
    });
    const semaphore = await Semaphore.deploy(await semaphoreVerifier.getAddress());
    await semaphore.waitForDeployment();

    const ElectionManager = await ethers.getContractFactory("ElectionManager");
    const electionManager = await ElectionManager.deploy(
      admin.address,
      oracle.address,
      await semaphore.getAddress()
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

    const RESULTS_ROLE = await electionManager.RESULTS_ROLE();
    await electionManager
      .connect(admin)
      .grantRole(RESULTS_ROLE, await resultsRegistry.getAddress());

    const voters = [
      new Identity("voter-1"),
      new Identity("voter-2"),
      new Identity("voter-3"),
      new Identity("voter-4"),
    ];
    const group = new Group(voters.map((v) => v.commitment));
    const { publicKey, privateKey } = await generateElectionKeyPair();
    const keyId = publicKeyId(publicKey);
    const { chainId } = await ethers.provider.getNetwork();

    return {
      admin,
      oracle,
      tallyAuthority,
      relayer,
      stranger,
      semaphoreVerifier,
      semaphore,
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

  describe("T01: ElectionManager + On-Chain Semaphore Group Integration", function () {
    it("creates Semaphore group, enforces roles/validation, and freezes live root", async function () {
      const { admin, oracle, stranger, semaphore, electionManager, keyId, voters, group } =
        await loadFixture(deployFixture);

      const now = await time.latest();
      const startTime = BigInt(now + 60);
      const endTime = BigInt(now + 3600);

      // Stranger cannot create election
      await expect(
        electionManager
          .connect(stranger)
          .createElection("BEM 2026", keyId, [1n, 2n], startTime, endTime)
      ).to.be.revertedWithCustomError(
        electionManager,
        "AccessControlUnauthorizedAccount"
      );

      // Validation guards
      await expect(
        electionManager
          .connect(admin)
          .createElection("", keyId, [1n, 2n], startTime, endTime)
      ).to.be.revertedWithCustomError(electionManager, "EmptyTitle");

      await expect(
        electionManager
          .connect(admin)
          .createElection("BEM 2026", ethers.ZeroHash, [1n, 2n], startTime, endTime)
      ).to.be.revertedWithCustomError(electionManager, "MissingKeyId");

      await expect(
        electionManager
          .connect(admin)
          .createElection("BEM 2026", keyId, [], startTime, endTime)
      ).to.be.revertedWithCustomError(electionManager, "EmptyCandidateList");

      await expect(
        electionManager
          .connect(admin)
          .createElection("BEM 2026", keyId, [2n, 1n], startTime, endTime)
      ).to.be.revertedWithCustomError(
        electionManager,
        "DuplicateOrUnsortedCandidateId"
      );

      await expect(
        electionManager
          .connect(admin)
          .createElection("BEM 2026", keyId, [1n, 2n], endTime, startTime)
      ).to.be.revertedWithCustomError(electionManager, "InvalidTimeRange");

      // Admin creates election -> automatically creates Semaphore group 0 owned by oracle
      await expect(
        electionManager
          .connect(admin)
          .createElection("BEM 2026", keyId, [1n, 2n], startTime, endTime)
      )
        .to.emit(electionManager, "ElectionCreated")
        .withArgs(1n, 0n, "BEM 2026", startTime, endTime);

      // Verify aligned 7-tuple getElection() ABI (SC-04)
      const [title, status, groupId, frozenRoot, encKeyId, st, et] =
        await electionManager.getElection(1n);
      expect(title).to.equal("BEM 2026");
      expect(status).to.equal(EffectiveStatus.Registration);
      expect(groupId).to.equal(0n);
      expect(frozenRoot).to.equal(ethers.ZeroHash);
      expect(encKeyId).to.equal(keyId);
      expect(st).to.equal(startTime);
      expect(et).to.equal(endTime);

      // Oracle is group admin on Semaphore
      expect(await semaphore.getGroupAdmin(groupId)).to.equal(oracle.address);

      // Cannot freeze empty group without explicit root
      await expect(
        electionManager.connect(admin).freezeElection(1n)
      ).to.be.revertedWithCustomError(electionManager, "MissingMerkleRoot");

      // Non-oracle cannot add members to Semaphore group
      await expect(
        semaphore.connect(stranger).addMember(groupId, voters[0].commitment)
      ).to.be.reverted;

      // Oracle registers all 4 voters on-chain in Semaphore
      await semaphore
        .connect(oracle)
        .addMembers(
          groupId,
          voters.map((v) => v.commitment)
        );
      expect(await semaphore.getMerkleTreeRoot(groupId)).to.equal(group.root);
      expect(await semaphore.getMerkleTreeDepth(groupId)).to.equal(BigInt(group.depth));

      // Admin freezes election -> snapshots root & depth from Semaphore
      await expect(electionManager.connect(admin).freezeElection(1n))
        .to.emit(electionManager, "MerkleRootFrozen")
        .withArgs(1n, groupId, group.root, BigInt(group.depth));

      // Root is now frozen in getElection() and cannot be modified via setMerkleRoot
      const [, statusAfterFreeze, , frozenRootAfter] =
        await electionManager.getElection(1n);
      expect(statusAfterFreeze).to.equal(EffectiveStatus.Registration);
      expect(BigInt(frozenRootAfter)).to.equal(group.root);

      await expect(
        electionManager
          .connect(oracle)
          .setMerkleRoot(1n, group.root, BigInt(group.depth))
      ).to.be.revertedWithCustomError(electionManager, "InvalidStatus");
    });

    it("supports autonomous start/end by timestamp and manual overrides", async function () {
      const { admin, oracle, semaphore, electionManager, keyId, voters } =
        await loadFixture(deployFixture);

      const now = await time.latest();
      const startTime = BigInt(now + 100);
      const endTime = BigInt(now + 500);

      await electionManager
        .connect(admin)
        .createElection("Auto Election", keyId, [1n, 2n], startTime, endTime);
      await semaphore
        .connect(oracle)
        .addMembers(
          0n,
          voters.map((v) => v.commitment)
        );
      await electionManager.connect(admin).freezeElection(1n);

      expect(await electionManager.isVotingOpen(1n)).to.equal(false);

      await time.increaseTo(startTime);
      expect(await electionManager.getEffectiveStatus(1n)).to.equal(
        EffectiveStatus.Voting
      );
      expect(await electionManager.isVotingOpen(1n)).to.equal(true);

      await time.increaseTo(endTime);
      expect(await electionManager.getEffectiveStatus(1n)).to.equal(
        EffectiveStatus.Closed
      );
      expect(await electionManager.isVotingOpen(1n)).to.equal(false);

      await expect(
        electionManager.connect(admin).closeVotingNow(1n)
      ).to.be.revertedWithCustomError(electionManager, "InvalidEffectiveStatus");

      // Second election: test manual openVotingNow + closeVotingNow
      const now2 = await time.latest();
      await electionManager
        .connect(admin)
        .createElection(
          "Manual Election",
          keyId,
          [1n, 2n],
          BigInt(now2 + 1000),
          BigInt(now2 + 5000)
        );
      await semaphore
        .connect(oracle)
        .addMembers(
          1n,
          voters.map((v) => v.commitment)
        );
      await electionManager.connect(admin).freezeElection(2n);

      await expect(electionManager.connect(admin).openVotingNow(2n)).to.emit(
        electionManager,
        "VotingOpenedEarly"
      );
      expect(await electionManager.isVotingOpen(2n)).to.equal(true);

      await expect(electionManager.connect(admin).closeVotingNow(2n)).to.emit(
        electionManager,
        "ElectionClosed"
      );
      expect(await electionManager.getEffectiveStatus(2n)).to.equal(
        EffectiveStatus.Closed
      );
    });
  });

  describe("T02 & T04: VotingContract + Cross-Language Hash Parity (packages/crypto)", function () {
    async function openElectionFixture() {
      const base = await loadFixture(deployFixture);
      const now = await time.latest();
      const startTime = BigInt(now + 300);
      const endTime = BigInt(now + 3600);

      await base.electionManager
        .connect(base.admin)
        .createElection("BEM 2026", base.keyId, [1n, 2n], startTime, endTime);
      await base.semaphore
        .connect(base.oracle)
        .addMembers(
          0n,
          base.voters.map((v) => v.commitment)
        );
      await base.electionManager.connect(base.admin).freezeElection(1n);
      await base.electionManager.connect(base.admin).openVotingNow(1n);

      return { ...base, electionId: 1n };
    }

    it("T04: matches packages/crypto/ballot-format.ts scope & message byte-for-byte", async function () {
      const { votingContract, publicKey, chainId, electionId } =
        await openElectionFixture();

      const votingAddress = await votingContract.getAddress();
      const offchainScope = electionScope({
        electionId,
        chainId,
        votingContract: votingAddress,
      });
      const onchainScope = await votingContract.computeScope(electionId);
      expect(onchainScope).to.equal(offchainScope);

      const offchainBallot = await encryptBallot(electionId, "1", publicKey);
      const offchainMessage = ballotMessage(offchainBallot);
      const onchainMessage = await votingContract.computeBallotMessage(
        electionId,
        toOnchainBallot(offchainBallot)
      );
      expect(onchainMessage).to.equal(offchainMessage);
    });

    it("T02: accepts valid encrypted ZK vote, exposes nullifierUsed, and blocks double voting", async function () {
      const { relayer, votingContract, voters, group, publicKey, chainId, electionId } =
        await openElectionFixture();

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

      expect(
        await votingContract.nullifierUsed(electionId, vote1.proof.nullifier)
      ).to.equal(false);

      const expectedBallotHash = ethers.keccak256(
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
      );

      await expect(
        votingContract
          .connect(relayer)
          .castVote(electionId, vote1.ballot, vote1.proof)
      )
        .to.emit(votingContract, "VoteCast")
        .withArgs(
          electionId,
          vote1.proof.nullifier,
          expectedBallotHash,
          vote1.proof.message,
          vote1.ballot.version,
          vote1.ballot.keyId,
          vote1.ballot.iv,
          vote1.ballot.wrappedKey,
          vote1.ballot.ciphertext
        );

      expect(await votingContract.ballotCount(electionId)).to.equal(1n);
      expect(
        await votingContract.nullifierUsed(electionId, vote1.proof.nullifier)
      ).to.equal(true);

      // Double vote attempt -> DoubleVotingDetected
      const vote2 = await buildSignedVote(
        voters[0],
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
          .castVote(electionId, vote2.ballot, vote2.proof)
      ).to.be.revertedWithCustomError(votingContract, "DoubleVotingDetected");
    });

    it("T02: rejects tampered ciphertext, empty fields, wrong keyId/root/scope, and forged proofs", async function () {
      const { relayer, votingContract, voters, group, publicKey, chainId, electionId } =
        await openElectionFixture();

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

      await expect(
        votingContract
          .connect(relayer)
          .castVote(electionId, { ...valid.ballot, ciphertext: "0x" }, valid.proof)
      ).to.be.revertedWithCustomError(votingContract, "EmptyBallotField");

      await expect(
        votingContract
          .connect(relayer)
          .castVote(electionId, { ...valid.ballot, version: 2 }, valid.proof)
      ).to.be.revertedWithCustomError(
        votingContract,
        "UnsupportedBallotVersion"
      );

      await expect(
        votingContract
          .connect(relayer)
          .castVote(
            electionId,
            { ...valid.ballot, keyId: ethers.ZeroHash },
            valid.proof
          )
      ).to.be.revertedWithCustomError(votingContract, "WrongEncryptionKey");

      await expect(
        votingContract
          .connect(relayer)
          .castVote(
            electionId,
            valid.ballot,
            { ...valid.proof, merkleTreeRoot: valid.proof.merkleTreeRoot + 1n }
          )
      ).to.be.revertedWithCustomError(votingContract, "InvalidMerkleRoot");

      await expect(
        votingContract
          .connect(relayer)
          .castVote(
            electionId,
            valid.ballot,
            { ...valid.proof, scope: valid.proof.scope + 1n }
          )
      ).to.be.revertedWithCustomError(votingContract, "InvalidScope");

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

    it("T02: rejects votes after close and allows same identity in a second election", async function () {
      const {
        admin,
        oracle,
        relayer,
        semaphore,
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

      // Election #2 with new Semaphore group (groupId = 1)
      const now = await time.latest();
      await electionManager
        .connect(admin)
        .createElection("BEM 2026 #2", keyId, [1n, 2n], BigInt(now + 300), BigInt(now + 3600));
      await semaphore
        .connect(oracle)
        .addMembers(
          1n,
          voters.map((v) => v.commitment)
        );
      await electionManager.connect(admin).freezeElection(2n);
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

  describe("T03: ResultsRegistry & Full Decryption Tally", function () {
    it("enforces candidate parity, ballot accounting, immutability, and markTallied()", async function () {
      const {
        admin,
        oracle,
        tallyAuthority,
        relayer,
        stranger,
        semaphore,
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

      const now = await time.latest();
      await electionManager
        .connect(admin)
        .createElection("BEM 2026", keyId, [1n, 2n], BigInt(now + 300), BigInt(now + 3600));
      await semaphore
        .connect(oracle)
        .addMembers(
          0n,
          voters.map((v) => v.commitment)
        );
      await electionManager.connect(admin).freezeElection(1n);
      await electionManager.connect(admin).openVotingNow(1n);

      const votingAddress = await votingContract.getAddress();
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

      // Cannot publish while Voting
      await expect(
        resultsRegistry
          .connect(tallyAuthority)
          .publishResults(1n, [1n, 2n], [1n, 1n], 0n, auditHash)
      ).to.be.revertedWithCustomError(resultsRegistry, "ElectionNotClosed");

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

      // Candidate list mismatch vs ElectionManager rejected (SC-05)
      await expect(
        resultsRegistry
          .connect(tallyAuthority)
          .publishResults(1n, [1n, 3n], [1n, 1n], 0n, auditHash)
      ).to.be.revertedWithCustomError(resultsRegistry, "CandidateListMismatch");

      // Ballot count mismatch rejected
      await expect(
        resultsRegistry
          .connect(tallyAuthority)
          .publishResults(1n, [1n, 2n], [1n, 0n], 0n, auditHash)
      ).to.be.revertedWithCustomError(resultsRegistry, "BallotCountMismatch");

      // Reconstruct encrypted ballots from VoteCast events and decrypt
      const events = await votingContract.queryFilter(
        votingContract.filters.VoteCast(1n)
      );
      expect(events.length).to.equal(2);

      const counts: Record<string, bigint> = { "1": 0n, "2": 0n };
      for (const ev of events) {
        const decrypted = await decryptBallot(
          {
            version: Number(ev.args.version) as 1,
            electionId: "1",
            keyId: ev.args.keyId,
            iv: ev.args.iv,
            wrappedKey: ev.args.wrappedKey,
            ciphertext: ev.args.ciphertext,
          },
          privateKey
        );
        counts[decrypted.candidateId] += 1n;
      }

      await expect(
        resultsRegistry
          .connect(tallyAuthority)
          .publishResults(1n, [1n, 2n], [counts["1"], counts["2"]], 0n, auditHash)
      ).to.emit(resultsRegistry, "ResultsPublished");

      expect(await resultsRegistry.isPublished(1n)).to.equal(true);
      const stored = await resultsRegistry.getResults(1n);
      expect(stored.totalBallots).to.equal(2n);
      expect(stored.auditHash).to.equal(auditHash);
      expect(await resultsRegistry.candidateVotes(1n, 1n)).to.equal(1n);
      expect(await resultsRegistry.candidateVotes(1n, 2n)).to.equal(1n);
      expect(await electionManager.getEffectiveStatus(1n)).to.equal(
        EffectiveStatus.Finalized
      );

      // Overwrite rejected
      await expect(
        resultsRegistry
          .connect(tallyAuthority)
          .publishResults(1n, [1n, 2n], [1n, 1n], 0n, auditHash)
      ).to.be.revertedWithCustomError(resultsRegistry, "ElectionNotClosed");
    });
  });
});
