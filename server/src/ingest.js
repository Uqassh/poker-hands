import fs from 'node:fs/promises';
import path from 'node:path';
import chokidar from 'chokidar';
import { config } from './config.js';
import { pool } from './db.js';
import { parsePokerStarsText } from './parser/pokerstars.js';
import { insertHandFull } from './repo.js';

async function parseFile(filePath, onHandInserted) {
  try {
    const text = await fs.readFile(filePath, 'utf8');
    const parsed = parsePokerStarsText(text);
    let insertedCount = 0;
    const conn = await pool.getConnection();
    try {
      for (const h of parsed) {
        await conn.beginTransaction();
        try {
          const res = await insertHandFull(conn, h);
          if (res.inserted) {
            insertedCount += 1;
            if (onHandInserted) onHandInserted(res.handId, h);
          }
          await conn.commit();
        } catch (e) {
          await conn.rollback();
          // Duplicate key or other issues; skip hand if exists
          if (e && e.code !== 'ER_DUP_ENTRY') {
            console.error('Error inserting hand', e);
          }
        }
      }
    } finally {
      conn.release();
    }
    if (insertedCount > 0) console.log(`Parsed ${filePath}: inserted ${insertedCount} new hands`);
  } catch (e) {
    console.error('Failed to parse file', filePath, e);
  }
}

async function listTxtFiles(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const e of entries) {
    if (e.isFile() && e.name.endsWith('.txt')) files.push(path.join(dir, e.name));
  }
  return files;
}

export async function startWatcher(io) {
  const historyDir = config.historyDir;
  await fs.mkdir(historyDir, { recursive: true }).catch(() => {});

  // initial scan
  const files = await listTxtFiles(historyDir);
  for (const f of files) {
    await parseFile(f, (handId, hand) => io?.emit('hand:new', { handId, psHandId: hand.header.psHandId }));
  }

  const watcher = chokidar.watch('*.txt', { cwd: historyDir, ignoreInitial: true, awaitWriteFinish: true });
  watcher.on('add', fname => parseFile(path.join(historyDir, fname), (handId, hand) => io?.emit('hand:new', { handId, psHandId: hand.header.psHandId })));
  watcher.on('change', fname => parseFile(path.join(historyDir, fname), (handId, hand) => io?.emit('hand:new', { handId, psHandId: hand.header.psHandId })));
  console.log('Watching history directory:', historyDir);
  return watcher;
}

async function runOnce() {
  const historyDir = config.historyDir;
  const files = await listTxtFiles(historyDir);
  for (const f of files) {
    await parseFile(f);
  }
  console.log('Backfill complete.');
}

if (process.argv.includes('--once')) {
  runOnce().then(() => process.exit(0));
}
