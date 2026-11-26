-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "RegistrationStatus" AS ENUM ('UNREGISTERED', 'PENDING_APPROVAL', 'REGISTERED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ElectionStatus" AS ENUM ('DRAFT', 'REGISTRATION', 'VOTING', 'CLOSED', 'FINALIZED');

-- CreateEnum
CREATE TYPE "RelayerTxStatus" AS ENUM ('QUEUED', 'SUBMITTED', 'CONFIRMED', 'REVERTED');

-- CreateTable
CREATE TABLE "Voter" (
    "id" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "department" TEXT,
    "passwordHash" TEXT NOT NULL,
    "isEligible" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Voter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ElectionMetadata" (
    "electionId" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" "ElectionStatus" NOT NULL DEFAULT 'DRAFT',
    "semaphoreGroupId" TEXT NOT NULL,
    "frozenMerkleRoot" TEXT,
    "encryptionKeyId" TEXT NOT NULL,
    "publicKeyJwk" JSONB NOT NULL,
    "startTime" TIMESTAMP(3) NOT NULL,
    "endTime" TIMESTAMP(3) NOT NULL,
    "createdTxHash" TEXT,
    "closedTxHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ElectionMetadata_pkey" PRIMARY KEY ("electionId")
);

-- CreateTable
CREATE TABLE "CandidateMetadata" (
    "id" TEXT NOT NULL,
    "electionId" INTEGER NOT NULL,
    "candidateId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "vision" TEXT,
    "metadataUri" TEXT,

    CONSTRAINT "CandidateMetadata_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VoterRegistration" (
    "id" TEXT NOT NULL,
    "voterId" TEXT NOT NULL,
    "electionId" INTEGER NOT NULL,
    "identityCommitment" TEXT NOT NULL,
    "status" "RegistrationStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
    "leafIndex" INTEGER,
    "onChainTxHash" TEXT,
    "registeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "onChainConfirmedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,

    CONSTRAINT "VoterRegistration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EligibilitySnapshot" (
    "id" TEXT NOT NULL,
    "electionId" INTEGER NOT NULL,
    "version" INTEGER NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "signature" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "processed" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EligibilitySnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RelayerTransactionLog" (
    "id" TEXT NOT NULL,
    "electionId" INTEGER NOT NULL,
    "nullifier" TEXT NOT NULL,
    "ballotHash" TEXT NOT NULL,
    "txHash" TEXT,
    "status" "RelayerTxStatus" NOT NULL DEFAULT 'QUEUED',
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmedAt" TIMESTAMP(3),

    CONSTRAINT "RelayerTransactionLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditBundle" (
    "id" TEXT NOT NULL,
    "electionId" INTEGER NOT NULL,
    "auditBundleHash" TEXT NOT NULL,
    "totalBallots" INTEGER NOT NULL,
    "validBallots" INTEGER NOT NULL,
    "invalidBallots" INTEGER NOT NULL,
    "resultsJson" JSONB NOT NULL,
    "exportedBallots" JSONB NOT NULL,
    "publishedTxHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditBundle_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Voter_externalId_key" ON "Voter"("externalId");

-- CreateIndex
CREATE UNIQUE INDEX "CandidateMetadata_electionId_candidateId_key" ON "CandidateMetadata"("electionId", "candidateId");

-- CreateIndex
CREATE INDEX "VoterRegistration_electionId_status_idx" ON "VoterRegistration"("electionId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "VoterRegistration_voterId_electionId_key" ON "VoterRegistration"("voterId", "electionId");

-- CreateIndex
CREATE UNIQUE INDEX "VoterRegistration_electionId_identityCommitment_key" ON "VoterRegistration"("electionId", "identityCommitment");

-- CreateIndex
CREATE UNIQUE INDEX "EligibilitySnapshot_electionId_version_key" ON "EligibilitySnapshot"("electionId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "RelayerTransactionLog_nullifier_key" ON "RelayerTransactionLog"("nullifier");

-- CreateIndex
CREATE UNIQUE INDEX "RelayerTransactionLog_txHash_key" ON "RelayerTransactionLog"("txHash");

-- CreateIndex
CREATE INDEX "RelayerTransactionLog_electionId_status_idx" ON "RelayerTransactionLog"("electionId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "AuditBundle_electionId_key" ON "AuditBundle"("electionId");

-- AddForeignKey
ALTER TABLE "CandidateMetadata" ADD CONSTRAINT "CandidateMetadata_electionId_fkey" FOREIGN KEY ("electionId") REFERENCES "ElectionMetadata"("electionId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoterRegistration" ADD CONSTRAINT "VoterRegistration_voterId_fkey" FOREIGN KEY ("voterId") REFERENCES "Voter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoterRegistration" ADD CONSTRAINT "VoterRegistration_electionId_fkey" FOREIGN KEY ("electionId") REFERENCES "ElectionMetadata"("electionId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditBundle" ADD CONSTRAINT "AuditBundle_electionId_fkey" FOREIGN KEY ("electionId") REFERENCES "ElectionMetadata"("electionId") ON DELETE RESTRICT ON UPDATE CASCADE;

