// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ISemaphore} from "@semaphore-protocol/contracts/interfaces/ISemaphore.sol";
import {ISemaphoreGroups} from "@semaphore-protocol/contracts/interfaces/ISemaphoreGroups.sol";

contract ElectionManager is AccessControl {
    bytes32 public constant ADMIN_ROLE = keccak256("ADMIN_ROLE");
    bytes32 public constant ORACLE_ROLE = keccak256("ORACLE_ROLE");
    bytes32 public constant RESULTS_ROLE = keccak256("RESULTS_ROLE");

    /// @dev Internal stored lifecycle state.
    enum StoredStatus {
        Draft,
        Registration,
        Frozen,
        Closed,
        Finalized
    }

    /// @dev Effective status ordinals aligned 1-to-1 with backend & oracle:
    /// 0 = DRAFT, 1 = REGISTRATION, 2 = VOTING, 3 = CLOSED, 4 = FINALIZED
    enum EffectiveStatus {
        Draft,
        Registration,
        Voting,
        Closed,
        Finalized
    }

    struct ElectionStorage {
        uint256 id;
        string title;
        uint256 groupId;
        bytes32 keyId;           // keccak256(n:e) of RSA public key from ballot-format.ts
        uint256 merkleRoot;      // Frozen Semaphore voter group root
        uint256 merkleTreeDepth; // Frozen Semaphore tree depth (1..32)
        uint64 startTime;        // Unix timestamp (seconds)
        uint64 endTime;          // Unix timestamp (seconds)
        StoredStatus status;
        bool exists;
        uint256[] candidateIds;
    }

    struct ElectionDetails {
        uint256 id;
        string title;
        uint256 groupId;
        bytes32 keyId;
        uint256 merkleRoot;
        uint256 merkleTreeDepth;
        uint64 startTime;
        uint64 endTime;
        StoredStatus storedStatus;
        EffectiveStatus effectiveStatus;
        bool frozen;
        uint256[] candidateIds;
    }

    ISemaphore public immutable semaphore;
    address public oracleGroupAdmin;

    uint256 public nextElectionId = 1;
    mapping(uint256 => ElectionStorage) private elections;

    error ZeroAddress();
    error EmptyTitle();
    error EmptyCandidateList();
    error DuplicateOrUnsortedCandidateId(uint256 candidateId);
    error ElectionNotFound(uint256 electionId);
    error InvalidTimeRange(uint64 startTime, uint64 endTime);
    error InvalidStatus(uint256 electionId, StoredStatus status);
    error InvalidEffectiveStatus(uint256 electionId, EffectiveStatus status);
    error MissingMerkleRoot(uint256 electionId);
    error MissingKeyId(uint256 electionId);
    error InvalidMerkleTreeDepth(uint256 electionId, uint256 merkleTreeDepth);

    /// @dev Matches backend & oracle ABI expectations.
    event ElectionCreated(
        uint256 indexed electionId,
        uint256 indexed groupId,
        string title,
        uint256 startTime,
        uint256 endTime
    );
    event MerkleRootUpdated(uint256 indexed electionId, uint256 merkleRoot, uint256 merkleTreeDepth);
    event MerkleRootFrozen(
        uint256 indexed electionId,
        uint256 indexed groupId,
        uint256 merkleRoot,
        uint256 merkleTreeDepth
    );
    event VotingOpenedEarly(uint256 indexed electionId, uint64 newStartTime);
    /// @dev Matches backend & oracle ABI expectations.
    event ElectionClosed(uint256 indexed electionId, uint256 timestamp);
    event ElectionTallied(uint256 indexed electionId);
    event OracleGroupAdminUpdated(address indexed previousAdmin, address indexed newAdmin);

    constructor(address admin, address oracle, address _semaphore) {
        if (admin == address(0) || oracle == address(0) || _semaphore == address(0)) {
            revert ZeroAddress();
        }
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(ADMIN_ROLE, admin);
        _grantRole(ORACLE_ROLE, oracle);
        semaphore = ISemaphore(_semaphore);
        oracleGroupAdmin = oracle;
    }

    function setOracleGroupAdmin(address newOracleGroupAdmin) external onlyRole(ADMIN_ROLE) {
        if (newOracleGroupAdmin == address(0)) {
            revert ZeroAddress();
        }
        address previous = oracleGroupAdmin;
        oracleGroupAdmin = newOracleGroupAdmin;
        emit OracleGroupAdminUpdated(previous, newOracleGroupAdmin);
    }

    /// @notice Creates a new election and deploys its official on-chain Semaphore voter group.
    function createElection(
        string calldata title,
        bytes32 keyId,
        uint256[] calldata candidateIds,
        uint64 startTime,
        uint64 endTime
    ) external onlyRole(ADMIN_ROLE) returns (uint256 electionId) {
        if (bytes(title).length == 0) {
            revert EmptyTitle();
        }
        if (keyId == bytes32(0)) {
            revert MissingKeyId(nextElectionId);
        }
        if (candidateIds.length == 0) {
            revert EmptyCandidateList();
        }
        for (uint256 i = 0; i < candidateIds.length; i++) {
            if (i > 0 && candidateIds[i] <= candidateIds[i - 1]) {
                revert DuplicateOrUnsortedCandidateId(candidateIds[i]);
            }
        }
        if (endTime <= startTime || endTime <= block.timestamp) {
            revert InvalidTimeRange(startTime, endTime);
        }

        electionId = nextElectionId++;
        uint256 groupId = semaphore.createGroup(oracleGroupAdmin);

        ElectionStorage storage election = elections[electionId];
        election.id = electionId;
        election.title = title;
        election.groupId = groupId;
        election.keyId = keyId;
        election.startTime = startTime;
        election.endTime = endTime;
        election.status = StoredStatus.Registration;
        election.exists = true;
        election.candidateIds = candidateIds;

        emit ElectionCreated(electionId, groupId, title, startTime, endTime);
    }

    /// @notice Optional explicit Merkle root setter for ORACLE_ROLE prior to freezing.
    function setMerkleRoot(
        uint256 electionId,
        uint256 merkleRoot,
        uint256 merkleTreeDepth
    ) external onlyRole(ORACLE_ROLE) {
        ElectionStorage storage election = elections[electionId];
        if (!election.exists) {
            revert ElectionNotFound(electionId);
        }
        if (election.status != StoredStatus.Registration) {
            revert InvalidStatus(electionId, election.status);
        }
        if (merkleRoot == 0) {
            revert MissingMerkleRoot(electionId);
        }
        if (merkleTreeDepth == 0 || merkleTreeDepth > 32) {
            revert InvalidMerkleTreeDepth(electionId, merkleTreeDepth);
        }

        election.merkleRoot = merkleRoot;
        election.merkleTreeDepth = merkleTreeDepth;

        emit MerkleRootUpdated(electionId, merkleRoot, merkleTreeDepth);
    }

    /// @notice Freezes the official Merkle root & depth from the on-chain Semaphore group
    /// (or from an explicitly set oracle root if the group has no direct members) and locks config.
    function freezeElection(uint256 electionId) external onlyRole(ADMIN_ROLE) {
        ElectionStorage storage election = elections[electionId];
        if (!election.exists) {
            revert ElectionNotFound(electionId);
        }
        if (election.status != StoredStatus.Registration) {
            revert InvalidStatus(electionId, election.status);
        }
        if (block.timestamp >= election.endTime) {
            revert InvalidTimeRange(election.startTime, election.endTime);
        }

        ISemaphoreGroups semaphoreGroups = ISemaphoreGroups(address(semaphore));
        uint256 groupSize = semaphoreGroups.getMerkleTreeSize(election.groupId);
        if (groupSize > 0) {
            uint256 liveRoot = semaphoreGroups.getMerkleTreeRoot(election.groupId);
            uint256 liveDepth = semaphoreGroups.getMerkleTreeDepth(election.groupId);
            if (liveRoot == 0) {
                revert MissingMerkleRoot(electionId);
            }
            if (liveDepth == 0 || liveDepth > 32) {
                revert InvalidMerkleTreeDepth(electionId, liveDepth);
            }
            election.merkleRoot = liveRoot;
            election.merkleTreeDepth = liveDepth;
        } else {
            if (election.merkleRoot == 0) {
                revert MissingMerkleRoot(electionId);
            }
            if (election.merkleTreeDepth == 0 || election.merkleTreeDepth > 32) {
                revert InvalidMerkleTreeDepth(electionId, election.merkleTreeDepth);
            }
        }

        election.status = StoredStatus.Frozen;

        emit MerkleRootFrozen(electionId, election.groupId, election.merkleRoot, election.merkleTreeDepth);
    }

    /// @notice Manual override to start voting immediately once the election is frozen.
    function openVotingNow(uint256 electionId) external onlyRole(ADMIN_ROLE) {
        ElectionStorage storage election = elections[electionId];
        if (!election.exists) {
            revert ElectionNotFound(electionId);
        }
        if (election.status != StoredStatus.Frozen) {
            revert InvalidStatus(electionId, election.status);
        }
        if (block.timestamp >= election.startTime || block.timestamp >= election.endTime) {
            revert InvalidEffectiveStatus(electionId, getEffectiveStatus(electionId));
        }

        election.startTime = uint64(block.timestamp);

        emit VotingOpenedEarly(electionId, election.startTime);
    }

    /// @notice Manual override to permanently close an active voting period early.
    function closeVotingNow(uint256 electionId) external onlyRole(ADMIN_ROLE) {
        ElectionStorage storage election = elections[electionId];
        if (!election.exists) {
            revert ElectionNotFound(electionId);
        }
        EffectiveStatus effectiveStatus = getEffectiveStatus(electionId);
        if (effectiveStatus != EffectiveStatus.Voting) {
            revert InvalidEffectiveStatus(electionId, effectiveStatus);
        }

        election.status = StoredStatus.Closed;

        emit ElectionClosed(electionId, block.timestamp);
    }

    /// @notice Called by ResultsRegistry once final results are immutably published.
    function markTallied(uint256 electionId) external onlyRole(RESULTS_ROLE) {
        ElectionStorage storage election = elections[electionId];
        if (!election.exists) {
            revert ElectionNotFound(electionId);
        }
        EffectiveStatus effectiveStatus = getEffectiveStatus(electionId);
        if (effectiveStatus != EffectiveStatus.Closed) {
            revert InvalidEffectiveStatus(electionId, effectiveStatus);
        }

        election.status = StoredStatus.Finalized;

        emit ElectionTallied(electionId);
    }

    /// @notice Aligned 7-tuple view consumed by Backend and Eligibility Oracle.
    function getElection(uint256 electionId)
        external
        view
        returns (
            string memory title,
            uint8 status,
            uint256 groupId,
            bytes32 frozenMerkleRoot,
            bytes32 encryptionKeyId,
            uint256 startTime,
            uint256 endTime
        )
    {
        ElectionStorage storage election = elections[electionId];
        if (!election.exists) {
            revert ElectionNotFound(electionId);
        }

        bool isFrozen = election.status != StoredStatus.Draft && election.status != StoredStatus.Registration;
        return (
            election.title,
            uint8(getEffectiveStatus(electionId)),
            election.groupId,
            isFrozen ? bytes32(election.merkleRoot) : bytes32(0),
            election.keyId,
            uint256(election.startTime),
            uint256(election.endTime)
        );
    }

    /// @notice Complete election details for VotingContract, ResultsRegistry, and auditors.
    function getElectionDetails(uint256 electionId) external view returns (ElectionDetails memory) {
        ElectionStorage storage election = elections[electionId];
        if (!election.exists) {
            revert ElectionNotFound(electionId);
        }

        return ElectionDetails({
            id: election.id,
            title: election.title,
            groupId: election.groupId,
            keyId: election.keyId,
            merkleRoot: election.merkleRoot,
            merkleTreeDepth: election.merkleTreeDepth,
            startTime: election.startTime,
            endTime: election.endTime,
            storedStatus: election.status,
            effectiveStatus: getEffectiveStatus(electionId),
            frozen: election.status != StoredStatus.Draft && election.status != StoredStatus.Registration,
            candidateIds: election.candidateIds
        });
    }

    function getCandidateIds(uint256 electionId) external view returns (uint256[] memory) {
        ElectionStorage storage election = elections[electionId];
        if (!election.exists) {
            revert ElectionNotFound(electionId);
        }
        return election.candidateIds;
    }

    function getEffectiveStatus(uint256 electionId) public view returns (EffectiveStatus) {
        ElectionStorage storage election = elections[electionId];
        if (!election.exists) {
            revert ElectionNotFound(electionId);
        }

        if (election.status == StoredStatus.Draft) {
            return EffectiveStatus.Draft;
        }
        if (election.status == StoredStatus.Registration) {
            return EffectiveStatus.Registration;
        }
        if (election.status == StoredStatus.Frozen) {
            if (block.timestamp < election.startTime) {
                return EffectiveStatus.Registration;
            }
            if (block.timestamp < election.endTime) {
                return EffectiveStatus.Voting;
            }
            return EffectiveStatus.Closed;
        }
        if (election.status == StoredStatus.Closed) {
            return EffectiveStatus.Closed;
        }
        return EffectiveStatus.Finalized;
    }

    function isVotingOpen(uint256 electionId) external view returns (bool) {
        return getEffectiveStatus(electionId) == EffectiveStatus.Voting;
    }
}
