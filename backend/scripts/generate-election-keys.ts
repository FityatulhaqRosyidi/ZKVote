import { ensureElectionKeyPair } from '../src/election/election-keys.util';

async function main() {
  const electionId = process.argv[2];

  if (!electionId || !/^[1-9]\d*$/.test(electionId)) {
    throw new Error(
      'Usage: tsx backend/scripts/generate-election-keys.ts <electionId>',
    );
  }

  const { keyId } = await ensureElectionKeyPair(electionId);

  console.log('Election:', electionId);
  console.log('Key ID:', keyId);
  console.log('RSA keys generated successfully');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
