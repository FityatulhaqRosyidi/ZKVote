import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface PersistedOracleState {
  lastProcessedVersionByElection: Record<string, number>;
  registeredCommitmentsByElection: Record<string, string[]>;
}

/**
 * Menyimpan state versi snapshot terakhir yang telah diproses per electionId
 * (proteksi anti-replay) serta daftar komitmen yang sudah terkonfirmasi on-chain.
 */
export class OracleStateStore {
  private readonly lastProcessedVersion = new Map<number, number>();
  private readonly registeredCommitments = new Map<number, Set<string>>();
  private readonly stateFilePath?: string;

  constructor(options?: { stateFilePath?: string }) {
    this.stateFilePath = options?.stateFilePath;
    if (this.stateFilePath) {
      this.loadFromDisk();
    }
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
    this.setLastProcessedVersion(electionId, version);
  }

  reset(): void {
    this.lastProcessedVersion.clear();
    this.registeredCommitments.clear();
    this.saveToDisk();
  }

  private loadFromDisk(): void {
    if (!this.stateFilePath || !existsSync(this.stateFilePath)) {
      return;
    }

    const raw = readFileSync(this.stateFilePath, 'utf-8');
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
    };

    writeFileSync(this.stateFilePath, JSON.stringify(data, null, 2), 'utf-8');
  }
}

