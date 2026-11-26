// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";

contract ElectionManager is AccessControl {
    bytes32 public constant ADMIN_ROLE = keccak256("ADMIN_ROLE");
    bytes32 public constant ORACLE_ROLE = keccak256("ORACLE_ROLE");
    bytes32 public constant RESULTS_ROLE = keccak256("RESULTS_ROLE");

    enum StoredStatus {
        Draft,
        Finalized,
        Closed,
        Tallied
    }

    enum EffectiveStatus {
        Draft,
        Scheduled,
        Voting,
        Closed,
        Tallied
    }

    struct Election {
        uint256 id;
        bytes32 keyId;           // keccak256(n:e) of RSA public key from ballot-format.ts
        uint256 merkleRoot;      // Semaphore voter group root
        uint256 merkleTreeDepth; // Semaphore tree depth (needed by SemaphoreVerifier)
        uint64 startTime;        // Unix timestamp (seconds)
        uint64 endTime;          // Unix timestamp (seconds)
        StoredStatus status;
        bool exists;
    }

    uint256 public nextElectionId = 1;
    mapping(uint256 => Election) private elections;

    error ElectionNotFound(uint256 electionId);
    error InvalidTimeRange(uint64 startTime, uint64 endTime);
    error InvalidStatus(uint256 electionId, StoredStatus status);
    error MissingMerkleRoot(uint256 electionId);
    error MissingKeyId(uint256 electionId);
    error InvalidMerkleTreeDepth(uint256 electionId, uint256 merkleTreeDepth);
    error ZeroAddress();

    event ElectionCreated(uint256 indexed electionId);
    event MerkleRootUpdated(uint256 indexed electionId, uint256 merkleRoot, uint256 merkleTreeDepth);
    event ElectionFinalized(uint256 indexed electionId);
    event VotingOpenedEarly(uint256 indexed electionId, uint64 newStartTime);
    event VotingClosedEarly(uint256 indexed electionId);
    event ElectionTallied(uint256 indexed electionId);


    constructor(address admin, address oracle) {
        if (admin == address(0) || oracle == address(0)) {
            revert ZeroAddress();
        }
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(ADMIN_ROLE, admin);
        _grantRole(ORACLE_ROLE, oracle);
    }

    function createElection(bytes32 keyId, uint64 startTime, uint64 endTime) external onlyRole(ADMIN_ROLE) returns (uint256 electionId) {
        if (keyId == bytes32(0)) {
            revert MissingKeyId(nextElectionId);
        }
        if (endTime <= startTime || endTime <= block.timestamp) {
            revert InvalidTimeRange(startTime, endTime);
        }

        electionId = nextElectionId++;
        elections[electionId] = Election({
            id: electionId,
            keyId: keyId,
            merkleRoot: 0,
            merkleTreeDepth: 0,
            startTime: startTime,
            endTime: endTime,
            status: StoredStatus.Draft,
            exists: true
        });

        emit ElectionCreated(electionId);
    }

    function setMerkleRoot(uint256 electionId, uint256 merkleRoot, uint256 merkleTreeDepth) external onlyRole(ORACLE_ROLE) {
        Election storage election = elections[electionId];
        if (!election.exists) {
            revert ElectionNotFound(electionId);
        }
        if (election.status != StoredStatus.Draft) {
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

    function finalizeElection(uint256 electionId) external onlyRole(ADMIN_ROLE) {
        Election storage election = elections[electionId];
        if (!election.exists) {
            revert ElectionNotFound(electionId);
        }
        if (election.status != StoredStatus.Draft) {
            revert InvalidStatus(electionId, election.status);
        }
        if (election.merkleRoot == 0) {
            revert MissingMerkleRoot(electionId);
        }
        if (block.timestamp >= election.endTime) {
            revert InvalidTimeRange(election.startTime, election.endTime);
        }

        election.status = StoredStatus.Finalized;

        emit ElectionFinalized(electionId);
    }

    function openVotingNow(uint256 electionId) external  onlyRole(ADMIN_ROLE) {
        Election storage election = elections[electionId];
        if (!election.exists) {
            revert ElectionNotFound(electionId);
        }
        EffectiveStatus effectiveStatus = getEffectiveStatus(electionId);
        if (effectiveStatus != EffectiveStatus.Scheduled) {
            revert InvalidStatus(electionId, election.status);
        }

        election.startTime = uint64(block.timestamp);

        emit VotingOpenedEarly(electionId, election.startTime);
    }

    function closeVotingNow(uint256 electionId) external onlyRole(ADMIN_ROLE) {
        Election storage election = elections[electionId];
        if (!election.exists) {
            revert ElectionNotFound(electionId);
        }
        EffectiveStatus effectiveStatus = getEffectiveStatus(electionId);
        if (effectiveStatus != EffectiveStatus.Voting) {
            revert InvalidStatus(electionId, election.status);
        }

        election.status = StoredStatus.Closed;

        emit VotingClosedEarly(electionId);
    }

    function markTallied(uint256 electionId) external onlyRole(RESULTS_ROLE) {
        Election storage election = elections[electionId];
        if (!election.exists) {
            revert ElectionNotFound(electionId);
        }
        EffectiveStatus effectiveStatus = getEffectiveStatus(electionId);
        if (effectiveStatus != EffectiveStatus.Closed) {
            revert InvalidStatus(electionId, election.status);
        }

        election.status = StoredStatus.Tallied;

        emit ElectionTallied(electionId);
    }

    function getElection(uint256 electionId) external view returns (Election memory) {
        Election storage election = elections[electionId];
        if (!election.exists) {
            revert ElectionNotFound(electionId);
        }
        return election;
    }

    function getEffectiveStatus(uint256 electionId) public view returns (EffectiveStatus) {
        Election storage election = elections[electionId];
        if (!election.exists) {
            revert ElectionNotFound(electionId);
        }

        if (election.status == StoredStatus.Draft) {
            return EffectiveStatus.Draft;
        } else if (election.status == StoredStatus.Finalized) {
            if (block.timestamp < election.startTime) {
                return EffectiveStatus.Scheduled;
            } else if (block.timestamp >= election.startTime && block.timestamp < election.endTime) {
                return EffectiveStatus.Voting;
            } else {
                return EffectiveStatus.Closed;
            }
        } else if (election.status == StoredStatus.Closed) {
            return EffectiveStatus.Closed;
        } else if (election.status == StoredStatus.Tallied) {
            return EffectiveStatus.Tallied;
        } else {
            revert InvalidStatus(electionId, election.status);
        }
    }

    function isVotingOpen(uint256 electionId) external view returns (bool) {
        EffectiveStatus effectiveStatus = getEffectiveStatus(electionId);
        return effectiveStatus == EffectiveStatus.Voting;
    }
}