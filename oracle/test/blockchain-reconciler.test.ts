import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Group } from '@semaphore-protocol/core';
import {
  Address,
  Hex,
  Log,
  TransactionReceipt,
  encodeEventTopics,
  encodeAbiParameters,
  parseAbiParameters,
} from 'viem';
import {
  OracleBlockchainClient,
  SEMAPHORE_GROUP_ABI,
} from '../src/clients/blockchain-client';
import {
  MerkleRootReconciler,
  computeLocalSemaphoreRoot,
} from '../src/sync/root-reconciler';

function createMockMemberAddedLog(params: {
  contractAddress: Address;
  groupId: bigint;
  index: bigint;
  identityCommitment: bigint;
  merkleTreeRoot: bigint;
  txHash: Hex;
  blockNumber: bigint;
}): Log<bigint, number, false> {
  const topics = encodeEventTopics({
    abi: SEMAPHORE_GROUP_ABI,
    eventName: 'MemberAdded',
    args: {
      groupId: params.groupId,
    },
  }) as [Hex, ...Hex[]];

  const data = encodeAbiParameters(
    parseAbiParameters('uint256 index, uint256 identityCommitment, uint256 merkleTreeRoot'),
    [params.index, params.identityCommitment, params.merkleTreeRoot],
  );

  return {
    address: params.contractAddress,
    blockHash: ('0x' + 'aa'.repeat(32)) as Hex,
    blockNumber: params.blockNumber,
    data,
    logIndex: 0,
    transactionHash: params.txHash,
    transactionIndex: 0,
    removed: false,
    topics,
  };
}

describe('OracleBlockchainClient — Transaksi Semaphore Group & Idempotensi On-Chain', () => {
  const SEMAPHORE_ADDRESS: Address =
    '0x0000000000000000000000000000000000000004';
  const GROUP_ID = 1n;

  it('mengirim transaksi addMember, mendekode event MemberAdded, dan menghindari transaksi duplikat saat komitmen sudah ada di on-chain (idempotensi)', async () => {
    const onChainGroup = new Group();
    const storedLogs: Array<Log<bigint, number, false>> = [];
    let writeContractCalls = 0;

    const mockPublicClient = {
      readContract: async ({
        functionName,
      }: {
        functionName: string;
      }): Promise<unknown> => {
        if (functionName === 'getMerkleTreeRoot') {
          return BigInt(onChainGroup.root);
        }
        if (functionName === 'getElection') {
          return [
            'Pemilihan Ketua BEM KM 2026',
            1, // REGISTRATION
            GROUP_ID,
            ('0x' + '00'.repeat(32)) as Hex,
            ('0x' + '11'.repeat(32)) as Hex,
            1_760_000_000n,
            1_760_600_000n,
          ] as const;
        }
        throw new Error(`Fungsi kontrak tidak dikenal: ${functionName}`);
      },
      getLogs: async (): Promise<Log[]> => {
        return [...storedLogs];
      },
      waitForTransactionReceipt: async ({
        hash,
      }: {
        hash: Hex;
      }): Promise<TransactionReceipt> => {
        const matchingLogs = storedLogs.filter(
          (l) => l.transactionHash === hash,
        );
        return {
          blockHash: ('0x' + 'bb'.repeat(32)) as Hex,
          blockNumber: matchingLogs[0]?.blockNumber ?? 10n,
          contractAddress: null,
          cumulativeGasUsed: 50000n,
          effectiveGasPrice: 1000000000n,
          from: '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC',
          gasUsed: 50000n,
          logs: matchingLogs,
          logsBloom: ('0x' + '00'.repeat(256)) as Hex,
          status: 'success',
          to: SEMAPHORE_ADDRESS,
          transactionHash: hash,
          transactionIndex: 0,
          type: 'eip1559',
        };
      },
    };

    const mockWalletClient = {
      writeContract: async ({
        functionName,
        args,
      }: {
        functionName: string;
        args?: readonly unknown[];
      }): Promise<Hex> => {
        writeContractCalls++;
        assert.equal(functionName, 'addMember');
        const [groupIdArg, commitmentArg] = args as [bigint, bigint];
        const leafIndex = BigInt(onChainGroup.size);
        onChainGroup.addMember(commitmentArg);
        const newRoot = BigInt(onChainGroup.root);

        const txHash = (`0x${writeContractCalls.toString(16).padStart(64, '0')}`) as Hex;
        const log = createMockMemberAddedLog({
          contractAddress: SEMAPHORE_ADDRESS,
          groupId: groupIdArg,
          index: leafIndex,
          identityCommitment: commitmentArg,
          merkleTreeRoot: newRoot,
          txHash,
          blockNumber: BigInt(100 + writeContractCalls),
        });
        storedLogs.push(log);
        return txHash;
      },
    };

    const client = new OracleBlockchainClient({
      publicClient: mockPublicClient as never,
      walletClient: mockWalletClient as never,
    });

    // 1. Baca status pemilihan on-chain
    const electionState = await client.getElectionOnChainState(1);
    assert.ok(electionState);
    assert.equal(electionState.phase, 'REGISTRATION');
    assert.equal(electionState.groupId, '1');
    assert.equal(electionState.frozenMerkleRoot, null);

    // 2. Pendaftaran komitmen pertama (belum ada di on-chain)
    const commitment1 = '1234567890123456789012345';
    const firstTx = await client.registerCommitmentOnChain(
      GROUP_ID,
      commitment1,
    );

    assert.equal(firstTx.alreadyOnChain, false);
    assert.equal(firstTx.leafIndex, 0);
    assert.equal(firstTx.blockNumber, 101);
    assert.equal(firstTx.identityCommitment, commitment1);
    assert.equal(firstTx.newMerkleRoot, onChainGroup.root.toString());
    assert.equal(writeContractCalls, 1);

    // 3. Panggilan ulang untuk komitmen yang sama (idempotensi):
    // Tidak boleh memicu writeContract baru, dan harus mengembalikan txHash & leafIndex historis
    const duplicateCall = await client.registerCommitmentOnChain(
      GROUP_ID,
      commitment1,
    );

    assert.equal(duplicateCall.alreadyOnChain, true);
    assert.equal(duplicateCall.txHash, firstTx.txHash);
    assert.equal(duplicateCall.leafIndex, 0);
    assert.equal(duplicateCall.blockNumber, 101);
    assert.equal(writeContractCalls, 1);
  });

  it('memproses batch komitmen campuran (sebagian sudah on-chain, sebagian baru) secara efisien', async () => {
    const onChainGroup = new Group();
    const storedLogs: Log[] = [];
    let writeContractCalls = 0;

    // Tambahkan 1 komitmen awal yang seolah sudah masuk di blok sebelumnya
    const preExistingCommitment = 9876543210987654321n;
    onChainGroup.addMember(preExistingCommitment);
    const initialTxHash = ('0x' + 'ab'.repeat(32)) as Hex;
    storedLogs.push(
      createMockMemberAddedLog({
        contractAddress: SEMAPHORE_ADDRESS,
        groupId: GROUP_ID,
        index: 0n,
        identityCommitment: preExistingCommitment,
        merkleTreeRoot: BigInt(onChainGroup.root),
        txHash: initialTxHash,
        blockNumber: 50n,
      }),
    );

    const mockPublicClient = {
      readContract: async () => BigInt(onChainGroup.root),
      getLogs: async () => [...storedLogs],
      waitForTransactionReceipt: async ({ hash }: { hash: Hex }) => {
        const matchingLogs = storedLogs.filter(
          (l) => l.transactionHash === hash,
        );
        return {
          blockHash: ('0x' + 'cc'.repeat(32)) as Hex,
          blockNumber: 60n,
          contractAddress: null,
          cumulativeGasUsed: 80000n,
          effectiveGasPrice: 1000000000n,
          from: '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC',
          gasUsed: 80000n,
          logs: matchingLogs,
          logsBloom: ('0x' + '00'.repeat(256)) as Hex,
          status: 'success',
          to: SEMAPHORE_ADDRESS,
          transactionHash: hash,
          transactionIndex: 0,
          type: 'eip1559',
        } as TransactionReceipt;
      },
    };

    const mockWalletClient = {
      writeContract: async ({
        functionName,
        args,
      }: {
        functionName: string;
        args?: readonly unknown[];
      }): Promise<Hex> => {
        writeContractCalls++;
        assert.equal(functionName, 'addMembers');
        const [groupIdArg, commitmentsArg] = args as [bigint, bigint[]];
        const batchTxHash = ('0x' + 'cd'.repeat(32)) as Hex;

        for (const c of commitmentsArg) {
          const idx = BigInt(onChainGroup.size);
          onChainGroup.addMember(c);
          storedLogs.push(
            createMockMemberAddedLog({
              contractAddress: SEMAPHORE_ADDRESS,
              groupId: groupIdArg,
              index: idx,
              identityCommitment: c,
              merkleTreeRoot: BigInt(onChainGroup.root),
              txHash: batchTxHash,
              blockNumber: 60n,
            }),
          );
        }

        return batchTxHash;
      },
    };

    const client = new OracleBlockchainClient({
      publicClient: mockPublicClient as never,
      walletClient: mockWalletClient as never,
    });

    const batchResults = await client.registerCommitmentsBatchOnChain(
      GROUP_ID,
      [
        preExistingCommitment.toString(),
        '1111111111111111111',
        '2222222222222222222',
      ],
      { useBatchContractCall: true },
    );

    assert.equal(batchResults.length, 3);
    assert.equal(writeContractCalls, 1);

    assert.equal(batchResults[0].alreadyOnChain, true);
    assert.equal(batchResults[0].leafIndex, 0);
    assert.equal(batchResults[0].txHash, initialTxHash);

    assert.equal(batchResults[1].alreadyOnChain, false);
    assert.equal(batchResults[1].leafIndex, 1);

    assert.equal(batchResults[2].alreadyOnChain, false);
    assert.equal(batchResults[2].leafIndex, 2);
  });
});

describe('MerkleRootReconciler — Rekonsiliasi Merkle Tree Lokal vs Smart Contract', () => {
  const commitments = [
    '1010101010101010101',
    '2020202020202020202',
    '3030303030303030303',
  ];

  it('memverifikasi kesamaan Merkle root lokal dengan on-chain tanpa resync jika seluruh anggota sinkron', async () => {
    const expectedRoot = computeLocalSemaphoreRoot(commitments);

    let getEventsCalled = 0;
    const mockBlockchainClient = {
      getOnChainMerkleTreeRoot: async () => expectedRoot,
      getMemberAddedEvents: async () => {
        getEventsCalled++;
        return [];
      },
    };

    const reconciler = new MerkleRootReconciler(mockBlockchainClient);
    const result = await reconciler.reconcileGroupRoot({
      groupId: '1',
      localMembers: commitments.map((c, idx) => ({
        leafIndex: idx,
        identityCommitment: c,
      })),
    });

    assert.equal(result.matched, true);
    assert.equal(result.resyncedFromChain, false);
    assert.equal(result.localRoot, expectedRoot);
    assert.equal(result.onChainRoot, expectedRoot);
    assert.equal(result.memberCount, 3);
    assert.equal(result.missingFromLocal.length, 0);
    assert.equal(getEventsCalled, 0);
  });

  it('mendeteksi perbedaan Merkle root lokal dan memulihkan daftar anggota kanonik dari event MemberAdded on-chain', async () => {
    const fullRoot = computeLocalSemaphoreRoot(commitments);

    const mockBlockchainClient = {
      getOnChainMerkleTreeRoot: async () => fullRoot,
      getMemberAddedEvents: async () => {
        const runningGroup = new Group();
        return commitments.map((c, idx) => {
          runningGroup.addMember(BigInt(c));
          return {
            groupId: '1',
            leafIndex: idx,
            identityCommitment: c,
            newMerkleRoot: runningGroup.root.toString(),
            txHash: `0x${(idx + 1).toString(16).padStart(64, '0')}`,
            blockNumber: 200 + idx,
          };
        });
      },
    };

    const reconciler = new MerkleRootReconciler(mockBlockchainClient);

    // State lokal hanya memiliki 2 dari 3 komitmen (kurang leafIndex = 2)
    const partialLocalMembers = commitments.slice(0, 2).map((c, idx) => ({
      leafIndex: idx,
      identityCommitment: c,
    }));

    const result = await reconciler.reconcileGroupRoot({
      groupId: '1',
      localMembers: partialLocalMembers,
    });

    assert.equal(result.resyncedFromChain, true);
    assert.equal(result.matched, true);
    assert.notEqual(result.localRoot, result.onChainRoot);
    assert.equal(result.reconstructedRootFromEvents, fullRoot);
    assert.equal(result.memberCount, 3);
    assert.equal(result.missingFromLocal.length, 1);
    assert.equal(result.missingFromLocal[0].leafIndex, 2);
    assert.equal(
      result.missingFromLocal[0].identityCommitment,
      commitments[2],
    );
  });
});
