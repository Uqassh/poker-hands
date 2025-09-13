import path from 'node:path';
import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '../../');

// Load environment from root .env first, then allow server/.env to override if present
dotenv.config({ path: path.join(projectRoot, '.env') });
dotenv.config({ path: path.join(projectRoot, 'server', '.env') });
// Finally, allow an external config directory to override (set by Electron main via PH_CONFIG_DIR)
if (process.env.PH_CONFIG_DIR) {
  try {
    dotenv.config({ path: path.join(process.env.PH_CONFIG_DIR, '.env') });
  } catch {}
}

export const config = {
  env: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT || 3001),
  historyDir: path.resolve(projectRoot, process.env.HISTORY_DIR || 'poker-hands-history'),
  db: {
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'pokerhands',
    connectionLimit: Number(process.env.DB_POOL || 10)
  }
};
