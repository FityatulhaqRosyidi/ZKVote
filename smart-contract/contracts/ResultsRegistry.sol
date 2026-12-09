// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ElectionManager} from "./ElectionManager.sol";
import {VotingContract} from "./VotingContract.sol";

contract ResultsRegistry is AccessControl {
    bytes32 public constant TALLY_ROLE = keccak256("TALLY_ROLE");

    ElectionManager public immutable electionManager;
    VotingContract public immutable votingContract;

    struct ElectionResult {
        uint256 electionId;
        uint256 totalBallots;
        uint256 invalidBallots;
        bytes32 auditHash;
        uint64 publishedAt;
        bool published;
        uint256[] candidateIds;
        uint256[] voteCounts;
    }

    mapping(uint256 => ElectionResult) private results;
    mapping(uint256 => mapping(uint256 => uint256)) public candidateVotes;

    error ZeroAddress();
    error ElectionNotClosed(uint256 electionId);
    error ResultsAlreadyPublished(uint256 electionId);
    error EmptyCandidateList(uint256 electionId);
    error LengthMismatch(uint256 electionId, uint256 candidateIdsLength, uint256 voteCountsLength);
    error CandidateListMismatch(uint256 electionId);
    error BallotCountMismatch(
        uint256 electionId,
        uint256 totalBallots,
        uint256 invalidBallots,
        uint256 totalValidVotes
    );
    error MissingAuditHash(uint256 electionId);
    error ResultsNotPublished(uint256 electionId);

    event ResultsPublished(
        uint256 indexed electionId,
        uint256 totalBallots,
        uint256 invalidBallots,
        bytes32 auditHash,
        uint64 publishedAt
    );

    constructor(
        address admin,
        address tallyAuthority,
        address _electionManager,
        address _votingContract
    ) {
        if (
            admin == address(0) ||
            tallyAuthority == address(0) ||
            _electionManager == address(0) ||
            _votingContract == address(0)
        ) {
            revert ZeroAddress();
        }
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(TALLY_ROLE, tallyAuthority);
        electionManager = ElectionManager(_electionManager);
        votingContract = VotingContract(_votingContract);
    }

    function publishResults(
        uint256 electionId,
        uint256[] calldata candidateIds,
        uint256[] calldata voteCounts,
        uint256 invalidBallots,
        bytes32 auditHash
    ) external onlyRole(TALLY_ROLE) {
        if (electionManager.getEffectiveStatus(electionId) != ElectionManager.EffectiveStatus.Closed) {
            revert ElectionNotClosed(electionId);
        }
        if (results[electionId].published) {
            revert ResultsAlreadyPublished(electionId);
        }
        if (candidateIds.length == 0) {
            revert EmptyCandidateList(electionId);
        }
        if (candidateIds.length != voteCounts.length) {
            revert LengthMismatch(electionId, candidateIds.length, voteCounts.length);
        }
        if (auditHash == bytes32(0)) {
            revert MissingAuditHash(electionId);
        }

        // Enforce candidate list parity with ElectionManager (single source of truth)
        uint256[] memory expectedCandidates = electionManager.getCandidateIds(electionId);
        if (candidateIds.length != expectedCandidates.length) {
            revert CandidateListMismatch(electionId);
        }

        uint256 totalValidVotes = 0;
        for (uint256 i = 0; i < candidateIds.length; i++) {
            if (candidateIds[i] != expectedCandidates[i]) {
                revert CandidateListMismatch(electionId);
            }
            totalValidVotes += voteCounts[i];
            candidateVotes[electionId][candidateIds[i]] = voteCounts[i];
        }

        uint256 totalBallots = votingContract.ballotCount(electionId);
        if (totalValidVotes + invalidBallots != totalBallots) {
            revert BallotCountMismatch(electionId, totalBallots, invalidBallots, totalValidVotes);
        }

        results[electionId] = ElectionResult({
            electionId: electionId,
            totalBallots: totalBallots,
            invalidBallots: invalidBallots,
            auditHash: auditHash,
            publishedAt: uint64(block.timestamp),
            published: true,
            candidateIds: candidateIds,
            voteCounts: voteCounts
        });

        electionManager.markTallied(electionId);

        emit ResultsPublished(
            electionId,
            totalBallots,
            invalidBallots,
            auditHash,
            uint64(block.timestamp)
        );
    }

    function getResults(uint256 electionId) external view returns (ElectionResult memory) {
        if (!results[electionId].published) {
            revert ResultsNotPublished(electionId);
        }
        return results[electionId];
    }

    function isPublished(uint256 electionId) external view returns (bool) {
        return results[electionId].published;
    }
}
