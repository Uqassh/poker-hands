import Fastify from 'fastify';
import cors from '@fastify/cors';
import { Server as SocketIOServer } from 'socket.io';
import { config } from './config.js';
import { startWatcher } from './ingest.js';
import { getHands, getPlayerStats, getTournaments, getTournamentsByFiles, getThreeBetByPosition, getCurrentTable } from './repo.js';

async function buildServer() {
  const app = Fastify({ logger: true });
  await app.register(cors, { origin: true });

  app.get('/api/health', async () => ({ ok: true }));
  app.get('/api/tournaments', async (req, reply) => {
    const limit = Number(req.query.limit || 50);
    const rows = await getTournaments(limit);
    return rows;
  });
  app.get('/api/tournaments/files', async (req, reply) => {
    const rows = await getTournamentsByFiles();
    return rows;
  });
  app.get('/api/hands', async (req, reply) => {
    const limit = Number(req.query.limit || 200);
    const rows = await getHands(limit);
    return rows;
  });
  app.get('/api/stats/players', async (req, reply) => {
    const q = req.query || {};
    const tournament_id = q.tournament_id ? Number(q.tournament_id) : null;
    const tournament_number = q.tournament_number ? Number(q.tournament_number) : null;
    const current_table_only = q.current_table_only === '1' || q.current_table_only === 1 || q.current_table_only === true || q.current_table_only === 'true';
    const base_tournament_id = q.base_tournament_id ? Number(q.base_tournament_id) : null;
    const buyin_min = q.buyin_min != null ? Number(q.buyin_min) : null;
    const buyin_max = q.buyin_max != null ? Number(q.buyin_max) : null;
    let street = (q.street || 'PREFLOP').toString().toUpperCase();
    if (!['PREFLOP','FLOP','TURN','RIVER'].includes(street)) street = 'PREFLOP';
    const rows = await getPlayerStats({
      tournamentId: tournament_id,
      tournamentNumber: tournament_number,
      currentTableOnly: current_table_only,
      baseTournamentId: base_tournament_id,
      buyinMin: buyin_min,
      buyinMax: buyin_max,
      threebetStreet: street,
    });
    return rows;
  });
  app.get('/api/stats/player/threebet-positions', async (req, reply) => {
    const q = req.query || {};
    const tournament_id = q.tournament_id ? Number(q.tournament_id) : null;
    const player_id = q.player_id ? Number(q.player_id) : null;
    if (!tournament_id || !player_id) {
      reply.code(400);
      return { error: 'tournament_id and player_id are required' };
    }
    const rows = await getThreeBetByPosition({ playerId: player_id, tournamentId: tournament_id });
    return rows;
  });
  app.get('/api/stats/player/chips-series', async (req, reply) => {
    const q = req.query || {};
    const tournament_id = q.tournament_id ? Number(q.tournament_id) : null;
    const player_id = q.player_id ? Number(q.player_id) : null;
    if (!tournament_id || !player_id) {
      reply.code(400);
      return { error: 'tournament_id and player_id are required' };
    }
    const { getPlayerChipsSeries } = await import('./repo.js');
    const rows = await getPlayerChipsSeries({ tournamentId: tournament_id, playerId: player_id });
    return rows;
  });

  // Current table (latest hand seating)
  app.get('/api/table/current', async (req, reply) => {
    const q = req.query || {};
    const tournament_id = q.tournament_id ? Number(q.tournament_id) : null;
    if (!tournament_id) {
      reply.code(400);
      return { error: 'tournament_id is required' };
    }
    const payload = await getCurrentTable(tournament_id);
    if (!payload) {
      reply.code(404);
      return { error: 'No hands found for tournament' };
    }
    return payload;
  });

  const listenPort = config.port;
  await app.listen({ port: listenPort, host: '0.0.0.0' });
  const io = new SocketIOServer(app.server, { cors: { origin: '*' } });
  io.on('connection', (socket) => {
    app.log.info(`socket connected ${socket.id}`);
  });

  await startWatcher(io);
  app.log.info(`Server listening on port ${listenPort}`);
}

buildServer().catch((err) => {
  console.error(err);
  process.exit(1);
});
