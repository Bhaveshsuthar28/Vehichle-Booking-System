/**
 * Reversible migration script to normalize legacy string `fare` values in `rides` to Numbers.
 *
 * Usage:
 *   node Backend/scripts/migrate-ride-fares.js           # Dry-run (no writes)
 *   node Backend/scripts/migrate-ride-fares.js --apply   # Apply numeric conversion
 *   node Backend/scripts/migrate-ride-fares.js --rollback # Restore string values from backup field
 */
import dotenv from 'dotenv';
import mongoose from 'mongoose';

dotenv.config({ path: './Backend/.env' });

const mode = process.argv.includes('--apply')
  ? 'apply'
  : process.argv.includes('--rollback')
  ? 'rollback'
  : 'dry-run';

async function main() {
  if (!process.env.MONGO_URI) {
    throw new Error('MONGO_URI is not set');
  }

  await mongoose.connect(process.env.MONGO_URI);
  const collection = mongoose.connection.collection('rides');

  if (mode === 'rollback') {
    const cursor = collection.find({ legacyFareString: { $exists: true } });
    let restored = 0;
    for await (const doc of cursor) {
      await collection.updateOne(
        { _id: doc._id },
        { $set: { fare: doc.legacyFareString }, $unset: { legacyFareString: '' } }
      );
      restored += 1;
    }
    console.log(JSON.stringify({ mode, restored }));
    return;
  }

  const cursor = collection.find({ fare: { $type: 'string' } });
  let inspected = 0;
  let updated = 0;
  let skipped = 0;

  for await (const doc of cursor) {
    inspected += 1;
    const numeric = Number(doc.fare);
    if (!Number.isFinite(numeric) || numeric < 0) {
      skipped += 1;
      continue;
    }
    if (mode === 'apply') {
      await collection.updateOne(
        { _id: doc._id },
        { $set: { fare: Math.round(numeric * 100) / 100, legacyFareString: doc.fare } }
      );
      updated += 1;
    }
  }

  console.log(JSON.stringify({ mode, inspected, updated, skipped }));
}

main()
  .then(() => mongoose.disconnect())
  .catch(async (err) => {
    console.error(err.message);
    await mongoose.disconnect();
    process.exit(1);
  });
