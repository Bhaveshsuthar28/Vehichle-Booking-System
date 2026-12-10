export const id = '008_fare_quotes_check_constraints';

export async function up(client) {
  // Prevent Citus cross-node reference-table lock deadlocks between local fare_quotes
  // and distributed rides transactions under concurrent idempotent booking requests.
  await client.query(`
    ALTER TABLE fare_quotes
      DROP CONSTRAINT IF EXISTS fare_quotes_vehicle_type_fkey,
      DROP CONSTRAINT IF EXISTS fare_quotes_currency_fkey,
      DROP CONSTRAINT IF EXISTS chk_fare_quotes_vehicle_type,
      DROP CONSTRAINT IF EXISTS chk_fare_quotes_currency;
  `);

  await client.query(`
    ALTER TABLE fare_quotes
      ADD CONSTRAINT chk_fare_quotes_vehicle_type CHECK (vehicle_type IN ('bike', 'auto', 'car')),
      ADD CONSTRAINT chk_fare_quotes_currency CHECK (currency = 'INR');
  `);
}

export async function down(client) {
  await client.query(`
    ALTER TABLE fare_quotes
      DROP CONSTRAINT IF EXISTS chk_fare_quotes_vehicle_type,
      DROP CONSTRAINT IF EXISTS chk_fare_quotes_currency;
  `);
}
