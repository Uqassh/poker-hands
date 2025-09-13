import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from './db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function ensureMigrationsTable() {
  await pool.query(`CREATE TABLE IF NOT EXISTS migrations (
    id INT PRIMARY KEY AUTO_INCREMENT,
    name VARCHAR(255) NOT NULL UNIQUE,
    applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  );`);
}

async function getApplied() {
  const [rows] = await pool.query('SELECT name FROM migrations');
  return new Set(rows.map(r => r.name));
}

async function applyMigration(filePath, name) {
  const sql = fs.readFileSync(filePath, 'utf8');
  await pool.query('START TRANSACTION');
  try {
    await pool.query(sql);
    await pool.query('INSERT INTO migrations (name) VALUES (?)', [name]);
    await pool.query('COMMIT');
    console.log(`Applied migration: ${name}`);
  } catch (e) {
    await pool.query('ROLLBACK');
    console.error(`Migration failed: ${name}`, e);
    process.exit(1);
  }
}

async function run() {
  await ensureMigrationsTable();
  const applied = await getApplied();
  const migrationsDir = path.resolve(__dirname, '../migrations');
  if (!fs.existsSync(migrationsDir)) {
    console.log('No migrations directory found');
    process.exit(0);
  }
  const files = fs.readdirSync(migrationsDir)
    .filter(f => f.endsWith('.sql'))
    .sort();
  for (const f of files) {
    if (!applied.has(f)) {
      await applyMigration(path.join(migrationsDir, f), f);
    }
  }
  console.log('Migrations up to date.');
  process.exit(0);
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
