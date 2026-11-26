import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { OracleConfirmationPayload } from '../types/snapshot';

export interface PersistedOracleState {
  lastProcessedVersionByElection: Record<string, number>;
  registeredCommitmentsByElection: Record<string, string[]>;
  pendingConfirmationsByElection?: Record<string, OracleConfirmationPayload>;
  lastSyncedMerkleRootByElection?: Record<
    string,
    { merkleRoot: string; merkleTreeDepth: number; txHash?: string }
  >;
}

/**
 * Menyimpan state versi snapshot terakhir yang telah diproses per electionId
 * (proteksi anti-replay), daftar komitmen yang sudah terkonfirmasi on-chain,
 * serta antrean callback konfirmasi yang belum terkirim ke backend saat terjadi restart.
 */
export class OracleStateStore {
  private readonly lastProcessedVersion = new Map<number, number>();
  private readonly registeredCommitments = new Map<number, Set<string>>();
  private readonly pendingConfirmations = new Map<
    number,
    OracleConfirmationPayload
  >();
  private readonly lastSyncedMerkleRoot = new Map<
    number,
    { merkleRoot: string; merkleTreeDepth: number; txHash?: string }
  >();
  private readonly stateFilePath?: string;

  constructor(options?: { stateFilePath?: string }) {
    this.stateFilePath = options?.stateFilePath;
    if (this.stateFilePath) {
      this.loadFromDisk();
    }
  }

  getStateFilePath(): string | undefined {
    return this.stateFilePath;
  }

  getLastProcessedVersion(electionId: number): number {
    return this.lastProcessedVersion.get(electionId) ?? 0;
  }

  setLastProcessedVersion(electionId: number, version: number): void {
    const current = this.getLastProcessedVersion(electionId);
    if (version < current) {
      throw new Error(
        `Tidak dapat menurunkan versi snapshot electionId=${electionId} dari ${current} ke ${version}`,
      );
    }
    this.lastProcessedVersion.set(electionId, version);
    this.saveToDisk();
  }

  getRegisteredCommitments(electionId: number): ReadonlySet<string> {
    return this.registeredCommitments.get(electionId) ?? new Set<string>();
  }

  hasRegisteredCommitment(
    electionId: number,
    identityCommitment: string,
  ): boolean {
    const normalized = BigInt(identityCommitment).toString();
    return (
      this.registeredCommitments.get(electionId)?.has(normalized) ?? false
    );
  }

  markCommitmentRegistered(
    electionId: number,
    identityCommitment: string,
  ): void {
    const normalized = BigInt(identityCommitment).toString();
    let set = this.registeredCommitments.get(electionId);
    if (!set) {
      set = new Set<string>();
      this.registeredCommitments.set(electionId, set);
    }
    set.add(normalized);
    this.saveToDisk();
  }

  setPendingConfirmation(
    electionId: number,
    payload: OracleConfirmationPayload,
  ): void {
    this.pendingConfirmations.set(electionId, payload);
    this.saveToDisk();
  }

  getPendingConfirmation(
    electionId: number,
  ): OracleConfirmationPayload | undefined {
    return this.pendingConfirmations.get(electionId);
  }

  clearPendingConfirmation(electionId: number): void {
    if (this.pendingConfirmations.delete(electionId)) {
      this.saveToDisk();
    }
  }

  setLastSyncedMerkleRoot(
    electionId: number,
    info: { merkleRoot: string; merkleTreeDepth: number; txHash?: string },
  ): void {
    this.lastSyncedMerkleRoot.set(electionId, info);
    this.saveToDisk();
  }

  getLastSyncedMerkleRoot(
    electionId: number,
  ):
    | { merkleRoot: string; merkleTreeDepth: number; txHash?: string }
    | undefined {
    return this.lastSyncedMerkleRoot.get(electionId);
  }

  markSnapshotProcessed(
    electionId: number,
    version: number,
    commitments: string[],
  ): void {
    for (const commitment of commitments) {
      const normalized = BigInt(commitment).toString();
      let set = this.registeredCommitments.get(electionId);
      if (!set) {
        set = new Set<string>();
        this.registeredCommitments.set(electionId, set);
      }
      set.add(normalized);
    }
    this.pendingConfirmations.delete(electionId);
    this.setLastProcessedVersion(electionId, version);
  }

  reset(): void {
    this.lastProcessedVersion.clear();
    this.registeredCommitments.clear();
    this.pendingConfirmations.clear();
    this.lastSyncedMerkleRoot.clear();
    this.saveToDisk();
  }

  private loadFromDisk(): void {
    if (!this.stateFilePath || !existsSync(this.stateFilePath)) {
      return;
    }

    const raw = readFileSync(this.stateFilePath, 'utf-8');
    if (!raw.trim()) {
      return;
    }
    const parsed = JSON.parse(raw) as Partial<PersistedOracleState>;

    if (parsed.lastProcessedVersionByElection) {
      for (const [key, version] of Object.entries(
        parsed.lastProcessedVersionByElection,
      )) {
        const electionId = Number(key);
        if (Number.isInteger(electionId) && typeof version === 'number') {
          this.lastProcessedVersion.set(electionId, version);
        }
      }
    }

    if (parsed.registeredCommitmentsByElection) {
      for (const [key, commitments] of Object.entries(
        parsed.registeredCommitmentsByElection,
      )) {
        const electionId = Number(key);
        if (Number.isInteger(electionId) && Array.isArray(commitments)) {
          this.registeredCommitments.set(
            electionId,
            new Set(commitments.map((c) => BigInt(c).toString())),
          );
        }
      }
    }

    if (parsed.pendingConfirmationsByElection) {
      for (const [key, payload] of Object.entries(
        parsed.pendingConfirmationsByElection,
      )) {
        const electionId = Number(key);
        if (
          Number.isInteger(electionId) &&
          payload &&
          Array.isArray(payload.confirmations)
        ) {
          this.pendingConfirmations.set(electionId, payload);
        }
      }
    }

    if (parsed.lastSyncedMerkleRootByElection) {
      for (const [key, info] of Object.entries(
        parsed.lastSyncedMerkleRootByElection,
      )) {
        const electionId = Number(key);
        if (
          Number.isInteger(electionId) &&
          info &&
          typeof info.merkleRoot === 'string' &&
          typeof info.merkleTreeDepth === 'number'
        ) {
          this.lastSyncedMerkleRoot.set(electionId, info);
        }
      }
    }
  }

  private saveToDisk(): void {
    if (!this.stateFilePath) {
      return;
    }

    const dir = dirname(this.stateFilePath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }

    const data: PersistedOracleState = {
      lastProcessedVersionByElection: Object.fromEntries(
        Array.from(this.lastProcessedVersion.entries()).map(([k, v]) => [
          String(k),
          v,
        ]),
      ),
      registeredCommitmentsByElection: Object.fromEntries(
        Array.from(this.registeredCommitments.entries()).map(([k, set]) => [
          String(k),
          Array.from(set),
        ]),
      ),
      pendingConfirmationsByElection: Object.fromEntries(
        Array.from(this.pendingConfirmations.entries()).map(([k, payload]) => [
          String(k),
          payload,
        ]),
      ),
      lastSyncedMerkleRootByElection: Object.fromEntries(
        Array.from(this.lastSyncedMerkleRoot.entries()).map(([k, info]) => [
          String(k),
          info,
        ]),
      ),
    };

    const serialized = JSON.stringify(data, null, 2);
    const tmpPath = `${this.stateFilePath}.tmp`;
    writeFileSync(tmpPath, serialized, 'utf-8');
    renameSync(tmpPath, this.stateFilePath);
  }
}

