import { generateSolanaTreasuryKeypair } from './solana';

async function main() {
  const generated = await generateSolanaTreasuryKeypair();
  console.log('Generated Solana Treasury Keypair for SolRamp:');
  console.log('');
  console.log(`Public Address (fund with SOL): ${generated.publicKey}`);
  console.log(`SOLANA_TREASURY_SECRET_KEY=${generated.secretKeyBase58}`);
  console.log('');
  console.log('Store SOLANA_TREASURY_SECRET_KEY in your server environment Secrets. Never expose it in client code.');
}

main().catch((err) => {
  console.error('Failed to generate Solana treasury keypair:', err);
  process.exit(1);
});
