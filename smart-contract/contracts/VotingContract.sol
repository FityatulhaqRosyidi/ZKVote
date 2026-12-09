// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ISemaphoreVerifier} from "@semaphore-protocol/contracts/interfaces/ISemaphoreVerifier.sol";
import {ElectionManager} from "./ElectionManager.sol";

contract VotingContract {
    // Matches packages/crypto/ballot-format.ts
    uint256 public constant SNARK_FIELD =
        21888242871839275222246405745257275088696311157297823662689037894645226208583;
    uint8 public constant BALLOT_VERSION = 1;

    ElectionManager public immutable electionManager;
    ISemaphoreVerifier public immutable semaphoreVerifier;

    struct BallotEnvelope {
        uint8 version;
        bytes32 keyId;
        bytes iv;
        bytes wrappedKey;
        bytes ciphertext;
    }

    struct SemaphoreProof {
        uint256 merkleTreeDepth;
        uint256 merkleTreeRoot;
        uint256 nullifier;
        uint256 message;
        uint256 scope;
        uint256[8] points;
    }

    mapping(uint256 => mapping(uint256 => bool)) public usedNullifiers;
    mapping(uint256 => uint256) public ballotCount;

    error ZeroAddress();
    error ElectionNotOpen(uint256 electionId);
    error UnsupportedBallotVersion(uint8 version);
    error EmptyBallotField();
    error WrongEncryptionKey(uint256 electionId, bytes32 keyId);
    error InvalidMerkleRoot(uint256 electionId, uint256 merkleRoot);
    error InvalidMerkleTreeDepth(uint256 electionId, uint256 merkleTreeDepth);
    error InvalidScope(uint256 electionId, uint256 scope);
    error BallotMessageMismatch(uint256 electionId, uint256 message);
    error DoubleVotingDetected(uint256 electionId, uint256 nullifier);
    error InvalidProof(uint256 electionId);

    /// @dev Emits full encrypted BallotEnvelope permanently on-chain for verifiable off-chain tally & audit.
    event VoteCast(
        uint256 indexed electionId,
        uint256 indexed nullifier,
        bytes32 ballotHash,
        uint256 message,
        uint8 version,
        bytes32 keyId,
        bytes iv,
        bytes wrappedKey,
        bytes ciphertext
    );

    constructor(address _electionManager, address _semaphoreVerifier) {
        if (_electionManager == address(0) || _semaphoreVerifier == address(0)) {
            revert ZeroAddress();
        }
        electionManager = ElectionManager(_electionManager);
        semaphoreVerifier = ISemaphoreVerifier(_semaphoreVerifier);
    }

    function computeScope(uint256 electionId) public view returns (uint256) {
        return
            uint256(
                keccak256(abi.encode("EVOTING_SCOPE_V1", block.chainid, address(this), electionId))
            ) % SNARK_FIELD;
    }

    function computeBallotMessage(
        uint256 electionId,
        BallotEnvelope calldata ballot
    ) public pure returns (uint256) {
        return
            uint256(
                keccak256(
                    abi.encode(
                        electionId,
                        ballot.keyId,
                        ballot.iv,
                        ballot.wrappedKey,
                        ballot.ciphertext
                    )
                )
            ) % SNARK_FIELD;
    }

    /// @notice Alias matching backend RelayerService ABI.
    function nullifierUsed(uint256 electionId, uint256 nullifier) external view returns (bool) {
        return usedNullifiers[electionId][nullifier];
    }

    function _hash(uint256 value) private pure returns (uint256) {
        return uint256(keccak256(abi.encodePacked(value))) >> 8;
    }

    function _verifyProof(SemaphoreProof calldata proof) private view returns (bool) {
        return
            semaphoreVerifier.verifyProof(
                [proof.points[0], proof.points[1]],
                [[proof.points[2], proof.points[3]], [proof.points[4], proof.points[5]]],
                [proof.points[6], proof.points[7]],
                [proof.merkleTreeRoot, proof.nullifier, _hash(proof.message), _hash(proof.scope)],
                proof.merkleTreeDepth
            );
    }

    function castVote(
        uint256 electionId,
        BallotEnvelope calldata ballot,
        SemaphoreProof calldata proof
    ) external {
        if (!electionManager.isVotingOpen(electionId)) {
            revert ElectionNotOpen(electionId);
        }

        if (ballot.version != BALLOT_VERSION) {
            revert UnsupportedBallotVersion(ballot.version);
        }
        if (ballot.iv.length == 0 || ballot.wrappedKey.length == 0 || ballot.ciphertext.length == 0) {
            revert EmptyBallotField();
        }

        {
            ElectionManager.ElectionDetails memory election = electionManager.getElectionDetails(electionId);
            if (ballot.keyId != election.keyId) {
                revert WrongEncryptionKey(electionId, ballot.keyId);
            }
            if (proof.merkleTreeRoot != election.merkleRoot) {
                revert InvalidMerkleRoot(electionId, proof.merkleTreeRoot);
            }
            if (proof.merkleTreeDepth != election.merkleTreeDepth) {
                revert InvalidMerkleTreeDepth(electionId, proof.merkleTreeDepth);
            }
        }

        if (proof.scope != computeScope(electionId)) {
            revert InvalidScope(electionId, proof.scope);
        }

        bytes32 ballotHash = keccak256(
            abi.encode(electionId, ballot.keyId, ballot.iv, ballot.wrappedKey, ballot.ciphertext)
        );
        uint256 expectedMessage = uint256(ballotHash) % SNARK_FIELD;
        if (proof.message != expectedMessage) {
            revert BallotMessageMismatch(electionId, proof.message);
        }

        if (usedNullifiers[electionId][proof.nullifier]) {
            revert DoubleVotingDetected(electionId, proof.nullifier);
        }

        if (!_verifyProof(proof)) {
            revert InvalidProof(electionId);
        }

        usedNullifiers[electionId][proof.nullifier] = true;
        ballotCount[electionId] += 1;

        emit VoteCast(
            electionId,
            proof.nullifier,
            ballotHash,
            expectedMessage,
            ballot.version,
            ballot.keyId,
            ballot.iv,
            ballot.wrappedKey,
            ballot.ciphertext
        );
    }
}
