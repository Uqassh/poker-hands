import fs from 'node:fs/promises';
import path from 'node:path';
import { pool } from './db.js';
import { config } from './config.js';

export async function getOrCreatePlayer(conn, name) {
  const [rows] = await conn.query('SELECT id FROM players WHERE name = ?', [name]);
  if (rows.length) return rows[0].id;
  const [res] = await conn.query('INSERT INTO players (name) VALUES (?)', [name]);
  return res.insertId;
}

export async function getOrCreateTournament(conn, tNum, buyinsRaw, maxSeats, game = 'NLHE') {
  // Parse buyinsRaw like "$12.30+$12.25+$2.45" optionally containing bounty
  let currency = 'USD', buyin_prize = null, buyin_bounty = null, fee = null;
  if (buyinsRaw) {
    const m = buyinsRaw.trim().match(/\$([0-9]+\.?[0-9]*)\+\$([0-9]+\.?[0-9]*)(?:\+\$([0-9]+\.?[0-9]*))?/);
    if (m) {
      buyin_prize = Number(m[1]);
      if (m[3] != null) { // has 3 parts
        buyin_bounty = Number(m[2]);
        fee = Number(m[3]);
      } else {
        buyin_bounty = 0;
        fee = Number(m[2]);
      }
    }
  }
  const [rows] = await conn.query('SELECT id FROM tournaments WHERE tournament_number = ?', [tNum]);
  if (rows.length) {
    const id = rows[0].id;
    await conn.query('UPDATE tournaments SET max_seats = COALESCE(max_seats, ?), game = COALESCE(game, ?), currency = COALESCE(currency, ?), buyin_prize = COALESCE(buyin_prize, ?), buyin_bounty = COALESCE(buyin_bounty, ?), fee = COALESCE(fee, ?) WHERE id = ?', [maxSeats, game, currency, buyin_prize, buyin_bounty, fee, id]);
    return id;
  }
  const [res] = await conn.query('INSERT INTO tournaments (tournament_number, max_seats, game, currency, buyin_prize, buyin_bounty, fee) VALUES (?,?,?,?,?,?,?)', [tNum, maxSeats, game, currency, buyin_prize, buyin_bounty, fee]);
  return res.insertId;
}

export async function insertHandFull(conn, parsedHand) {
  const { header, table, seats, actions, board, holeCards, ante, totalPot, rake } = parsedHand;
  const [exists] = await conn.query('SELECT id FROM hands WHERE pokerstars_hand_id = ?', [header.psHandId]);
  if (exists.length) return { handId: exists[0].id, inserted: false };

  const tournamentId = await getOrCreateTournament(conn, header.tournamentNumber, header.buyinsRaw, table?.maxSeats ?? null);

  const [handRes] = await conn.query(
    `INSERT INTO hands (pokerstars_hand_id, tournament_id, table_name, max_seats, button_seat, level_label, small_blind, big_blind, ante, started_at, total_pot, rake, board_flop, board_turn, board_river)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [header.psHandId, tournamentId, table?.tableName ?? null, table?.maxSeats ?? null, table?.buttonSeat ?? null, header.level, header.sb, header.bb, ante ?? null, new Date(header.startedAt), totalPot ?? null, rake ?? null, board.flop, board.turn, board.river]
  );
  const handId = handRes.insertId;

  // Insert players for seats
  const nameToId = new Map();
  for (const s of seats) {
    const pid = await getOrCreatePlayer(conn, s.name);
    nameToId.set(s.name, pid);
    await conn.query('INSERT INTO hand_players (hand_id, player_id, seat_no, stack_start, bounty, is_button) VALUES (?,?,?,?,?,?)', [handId, pid, s.seat, s.stack, s.bounty, table?.buttonSeat === s.seat]);
  }

  // Insert actions
  for (const a of actions) {
    const pid = a.player ? (nameToId.get(a.player) || await getOrCreatePlayer(conn, a.player)) : null;
    await conn.query(
      'INSERT INTO actions (hand_id, street, action_order, player_id, action_type, amount, raise_to, info) VALUES (?,?,?,?,?,?,?,?)',
      [handId, a.street, a.action_order, pid, a.type, a.amount ?? null, a.raise_to ?? null, a.info]
    );
  }

  // Insert hole cards
  for (const h of holeCards) {
    const pid = nameToId.get(h.player) || await getOrCreatePlayer(conn, h.player);
    await conn.query('INSERT INTO hole_cards (hand_id, player_id, card1, card2, revealed_by, shown) VALUES (?,?,?,?,?,?)', [handId, pid, h.c1, h.c2, h.by, true]);
  }

  return { handId, inserted: true };
}

export async function getTournaments(limit = 50) {
  const [rows] = await pool.query('SELECT * FROM tournaments ORDER BY id DESC LIMIT ?', [Number(limit)]);
  return rows;
}

export async function getTournamentsByFiles() {
  const dir = config.historyDir;
  let files = [];
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      if (e.isFile() && e.name.endsWith('.txt')) files.push(e.name);
    }
  } catch (e) {
    return [];
  }
  const results = [];
  for (const name of files) {
    const full = path.join(dir, name);
    let stat;
    try { stat = await fs.stat(full); } catch { continue; }
    const m = name.match(/T(\d+)/);
    const tournament_number = m ? Number(m[1]) : null;
    let tournament_id = null;
    if (tournament_number) {
      try {
        const [rows] = await pool.query('SELECT id FROM tournaments WHERE tournament_number = ?', [tournament_number]);
        if (rows.length) tournament_id = rows[0].id;
      } catch (e) {
        // DB might be unavailable; degrade gracefully by leaving tournament_id as null
      }
    }
    results.push({ filename: name, mtime: stat.mtimeMs, tournament_number, tournament_id });
  }
  results.sort((a,b) => b.mtime - a.mtime);
  return results;
}

export async function getHands(limit = 200) {
  const [rows] = await pool.query('SELECT h.*, t.tournament_number FROM hands h JOIN tournaments t ON t.id = h.tournament_id ORDER BY h.started_at DESC LIMIT ?', [Number(limit)]);
  return rows;
}

export async function getPlayerStats(options = {}) {
  let { tournamentId = null, tournamentNumber = null, currentTableOnly = false, baseTournamentId = null, buyinMin = null, buyinMax = null, threebetStreet = 'PREFLOP' } = options;
  // normalize and validate street
  threebetStreet = String(threebetStreet || 'PREFLOP').toUpperCase();
  if (!['PREFLOP','FLOP','TURN','RIVER'].includes(threebetStreet)) threebetStreet = 'PREFLOP';

  // Resolve tournamentId if only tournamentNumber provided
  let tId = tournamentId;
  if (!tId && tournamentNumber) {
    const [trows] = await pool.query('SELECT id FROM tournaments WHERE tournament_number = ?', [tournamentNumber]);
    if (trows.length) tId = trows[0].id; else return [];
  }

  // Compute player restriction set from baseTournamentId (latest hand)
  let restrictPlayerIds = null;
  const baseId = baseTournamentId || (tId && currentTableOnly ? tId : null);
  if (baseId) {
    const [lastHandRows] = await pool.query('SELECT id FROM hands WHERE tournament_id = ? ORDER BY started_at DESC LIMIT 1', [baseId]);
    if (lastHandRows.length) {
      const lastHandId = lastHandRows[0].id;
      const [pidsRows] = await pool.query('SELECT DISTINCT player_id FROM hand_players WHERE hand_id = ?', [lastHandId]);
      restrictPlayerIds = new Set(pidsRows.map(r => r.player_id));
    } else {
      return [];
    }
  }

  // Build filtering for scope
  const buyinFilterExpr = '(COALESCE(t.buyin_prize,0)+COALESCE(t.buyin_bounty,0)+COALESCE(t.fee,0))';
  const hasBuyinFilter = buyinMin != null || buyinMax != null;

  // hands a player sat in
  let handsSql = `SELECT hp.player_id, COUNT(DISTINCT hp.hand_id) AS hands_played FROM hand_players hp`;
  const handsParams = [];
  if (tId) {
    handsSql += ' JOIN hands hfilter ON hfilter.id = hp.hand_id AND hfilter.tournament_id = ?';
    handsParams.push(tId);
  } else if (hasBuyinFilter) {
    handsSql += ' JOIN hands hfilter ON hfilter.id = hp.hand_id JOIN tournaments t ON t.id = hfilter.tournament_id WHERE 1=1';
    if (buyinMin != null) { handsSql += ` AND ${buyinFilterExpr} >= ?`; handsParams.push(Number(buyinMin)); }
    if (buyinMax != null) { handsSql += ` AND ${buyinFilterExpr} < ?`; handsParams.push(Number(buyinMax)); }
  }
  if (!tId && !hasBuyinFilter) {
    handsSql += ' WHERE 1=1';
  }
  handsSql += ' GROUP BY hp.player_id';
  const [handsPlayed] = await pool.query(handsSql, handsParams);

  // VPIP
  let vpipSql = `SELECT a.player_id, COUNT(DISTINCT a.hand_id) AS vpip_hands FROM actions a`;
  const vpipParams = [];
  if (tId) {
    vpipSql += ' JOIN hands h2 ON h2.id = a.hand_id AND h2.tournament_id = ?';
    vpipParams.push(tId);
  } else if (hasBuyinFilter) {
    vpipSql += ' JOIN hands h2 ON h2.id = a.hand_id JOIN tournaments t ON t.id = h2.tournament_id WHERE 1=1';
    if (buyinMin != null) { vpipSql += ` AND ${buyinFilterExpr} >= ?`; vpipParams.push(Number(buyinMin)); }
    if (buyinMax != null) { vpipSql += ` AND ${buyinFilterExpr} < ?`; vpipParams.push(Number(buyinMax)); }
  }
  if (tId || !hasBuyinFilter) {
    vpipSql += ' WHERE 1=1';
  }
  vpipSql += " AND a.street = 'PREFLOP' AND a.action_type IN ('CALL','RAISE') GROUP BY a.player_id";
  const [vpip] = await pool.query(vpipSql, vpipParams);

  // PFR
  let pfrSql = `SELECT a.player_id, COUNT(DISTINCT a.hand_id) AS pfr_hands FROM actions a`;
  const pfrParams = [];
  if (tId) {
    pfrSql += ' JOIN hands h3 ON h3.id = a.hand_id AND h3.tournament_id = ?';
    pfrParams.push(tId);
  } else if (hasBuyinFilter) {
    pfrSql += ' JOIN hands h3 ON h3.id = a.hand_id JOIN tournaments t ON t.id = h3.tournament_id WHERE 1=1';
    if (buyinMin != null) { pfrSql += ` AND ${buyinFilterExpr} >= ?`; pfrParams.push(Number(buyinMin)); }
    if (buyinMax != null) { pfrSql += ` AND ${buyinFilterExpr} < ?`; pfrParams.push(Number(buyinMax)); }
  }
  if (tId || !hasBuyinFilter) {
    pfrSql += ' WHERE 1=1';
  }
  pfrSql += " AND a.street = 'PREFLOP' AND a.action_type = 'RAISE' GROUP BY a.player_id";
  const [pfr] = await pool.query(pfrSql, pfrParams);

  // Accurate 3-bet made and opportunities on selected street
  // threebet_made: a RAISE with exactly one prior RAISE on the street; for postflop also require a prior BET
  let tbMadeSql = `SELECT a.player_id, COUNT(*) AS threebet_made FROM actions a`;
  const tbMadeParams = [];
  if (tId) {
    tbMadeSql += ' JOIN hands h4 ON h4.id = a.hand_id AND h4.tournament_id = ?';
    tbMadeParams.push(tId);
  } else if (hasBuyinFilter) {
    tbMadeSql += ' JOIN hands h4 ON h4.id = a.hand_id JOIN tournaments t ON t.id = h4.tournament_id WHERE 1=1';
    if (buyinMin != null) { tbMadeSql += ` AND ${buyinFilterExpr} >= ?`; tbMadeParams.push(Number(buyinMin)); }
    if (buyinMax != null) { tbMadeSql += ` AND ${buyinFilterExpr} < ?`; tbMadeParams.push(Number(buyinMax)); }
  }
  if (tId || !hasBuyinFilter) {
    tbMadeSql += ' WHERE 1=1';
  }
  tbMadeSql += " AND a.street = ? AND a.action_type = 'RAISE' AND (\n      ( ? = 'PREFLOP' AND (SELECT COUNT(*) FROM actions x WHERE x.hand_id=a.hand_id AND x.street=a.street AND x.action_type='RAISE' AND x.action_order < a.action_order) = 1 )\n      OR ( ? <> 'PREFLOP' AND EXISTS (SELECT 1 FROM actions b WHERE b.hand_id=a.hand_id AND b.street=a.street AND b.action_type='BET' AND b.action_order < a.action_order)\n           AND (SELECT COUNT(*) FROM actions x WHERE x.hand_id=a.hand_id AND x.street=a.street AND x.action_type='RAISE' AND x.action_order < a.action_order) = 1 )\n    ) GROUP BY a.player_id";
  tbMadeParams.push(threebetStreet, threebetStreet, threebetStreet);
  const [threebetMade] = await pool.query(tbMadeSql, tbMadeParams);

  // threebet opportunities: before player's first action on the street there was an open (preflop) or bet+raise (postflop)
  let tbOppSql = `WITH first_act AS (\n      SELECT a.hand_id, a.player_id, MIN(a.action_order) AS first_order\n      FROM actions a`;
  if (tId) {
    tbOppSql += ' JOIN hands h4o ON h4o.id = a.hand_id AND h4o.tournament_id = ?';
  } else if (hasBuyinFilter) {
    tbOppSql += ' JOIN hands h4o ON h4o.id = a.hand_id JOIN tournaments t ON t.id = h4o.tournament_id WHERE 1=1';
  }
  tbOppSql += `\n      WHERE a.street = ?\n      GROUP BY a.hand_id, a.player_id\n    )\n    SELECT fa.player_id, COUNT(*) AS threebet_opportunities\n    FROM first_act fa\n    WHERE (\n      (? = 'PREFLOP' AND EXISTS (SELECT 1 FROM actions prev WHERE prev.hand_id = fa.hand_id AND prev.street = ? AND prev.action_type = 'RAISE' AND prev.action_order < fa.first_order))\n      OR (? <> 'PREFLOP' AND EXISTS (SELECT 1 FROM actions prevb WHERE prevb.hand_id = fa.hand_id AND prevb.street = ? AND prevb.action_type = 'BET' AND prevb.action_order < fa.first_order)\n               AND EXISTS (SELECT 1 FROM actions prevr WHERE prevr.hand_id = fa.hand_id AND prevr.street = ? AND prevr.action_type = 'RAISE' AND prevr.action_order < fa.first_order))\n    )\n    GROUP BY fa.player_id`;
  const tbOppParams = [];
  if (tId) {
    tbOppParams.push(tId);
  }
  else if (hasBuyinFilter) {
    // no extra params here; filters already embedded
  }
  // bind parameters in order:
  // if tId present -> tournamentId, then street for WHERE a.street = ?, then 5 occurrences in condition block
  tbOppParams.push(threebetStreet, threebetStreet, threebetStreet, threebetStreet, threebetStreet, threebetStreet);
  const [threebetOpp] = await pool.query(tbOppSql, tbOppParams);

  // Fold to 3-bet: find first 3-bet in each hand/street, then count opportunities (acted before it) and folds (first action after is FOLD)
  let f3Sql = `WITH acts AS (\n      SELECT a.* FROM actions a`;
  const f3Params = [];
  if (tId) {
    f3Sql += ' JOIN hands hf ON hf.id = a.hand_id AND hf.tournament_id = ?';
    f3Params.push(tId);
  } else if (hasBuyinFilter) {
    f3Sql += ' JOIN hands hf ON hf.id = a.hand_id JOIN tournaments t ON t.id = hf.tournament_id WHERE 1=1';
    if (buyinMin != null) { f3Sql += ` AND ${buyinFilterExpr} >= ?`; f3Params.push(Number(buyinMin)); }
    if (buyinMax != null) { f3Sql += ` AND ${buyinFilterExpr} < ?`; f3Params.push(Number(buyinMax)); }
  }
  if (tId || !hasBuyinFilter) {
    f3Sql += ' WHERE 1=1';
  }
  f3Sql += ` AND a.street = ?\n    ), tbe AS (\n      SELECT a.hand_id, MIN(a.action_order) AS tb_order\n      FROM acts a\n      WHERE a.action_type = 'RAISE'\n        AND (SELECT COUNT(*) FROM acts x WHERE x.hand_id=a.hand_id AND x.street=a.street AND x.action_type='RAISE' AND x.action_order < a.action_order) = 1\n      GROUP BY a.hand_id\n    ), pre_players AS (\n      SELECT a.hand_id, a.player_id, MIN(a.action_order) AS first_before_tb\n      FROM acts a\n      JOIN tbe ON tbe.hand_id = a.hand_id\n      WHERE a.action_order < tbe.tb_order AND a.action_type IN ('RAISE','CALL')\n      GROUP BY a.hand_id, a.player_id\n    ), responses AS (\n      SELECT a.hand_id, a.player_id,\n             MIN(a.action_order) AS first_after_tb,\n             MIN(CASE WHEN a.action_type='FOLD' THEN a.action_order END) AS first_fold_after_tb\n      FROM acts a\n      JOIN tbe ON tbe.hand_id = a.hand_id\n      WHERE a.action_order > tbe.tb_order\n      GROUP BY a.hand_id, a.player_id\n    )\n    SELECT p.player_id,\n           COUNT(*) AS f3_opportunities,\n           SUM(CASE WHEN r.first_after_tb IS NOT NULL AND r.first_after_tb = r.first_fold_after_tb THEN 1 ELSE 0 END) AS f3_folds\n    FROM pre_players p\n    JOIN tbe ON tbe.hand_id = p.hand_id\n    LEFT JOIN responses r ON r.hand_id = p.hand_id AND r.player_id = p.player_id\n    GROUP BY p.player_id`;
  f3Params.push(threebetStreet);
  const [foldTo3betRows] = await pool.query(f3Sql, f3Params);

  // names
  const [names] = await pool.query('SELECT id, name FROM players');
  const byId = new Map(names.map(n => [n.id, n.name]));
  const mapMetric = (rows, key) => {
    const m = new Map();
    rows.forEach(r => m.set(r.player_id, r[key] ?? 0));
    return m;
  };
  const handsMap = mapMetric(handsPlayed, 'hands_played');
  const vpipMap = mapMetric(vpip, 'vpip_hands');
  const pfrMap = mapMetric(pfr, 'pfr_hands');
  const tbMadeMap = mapMetric(threebetMade, 'threebet_made');
  const tbOppMap = mapMetric(threebetOpp, 'threebet_opportunities');
  const f3OppMap = mapMetric(foldTo3betRows, 'f3_opportunities');
  const f3FoldMap = mapMetric(foldTo3betRows, 'f3_folds');

  // Aggression components per selected street (BR, CALLS, CHECKS)
  let aggSql = `SELECT a.player_id,
                       SUM(CASE WHEN a.action_type IN ('BET','RAISE') THEN 1 ELSE 0 END) AS br,
                       SUM(CASE WHEN a.action_type = 'CALL' THEN 1 ELSE 0 END) AS calls,
                       SUM(CASE WHEN a.action_type = 'CHECK' THEN 1 ELSE 0 END) AS checks,
                       COUNT(DISTINCT CASE WHEN a.action_type IN ('BET','RAISE','CALL','CHECK') THEN a.hand_id END) AS af_hands
                FROM actions a`;
  const aggParams = [];
  if (tId) {
    aggSql += ' JOIN hands h6 ON h6.id = a.hand_id AND h6.tournament_id = ?';
    aggParams.push(tId);
  } else if (hasBuyinFilter) {
    aggSql += ' JOIN hands h6 ON h6.id = a.hand_id JOIN tournaments t ON t.id = h6.tournament_id WHERE 1=1';
    if (buyinMin != null) { aggSql += ` AND ${buyinFilterExpr} >= ?`; aggParams.push(Number(buyinMin)); }
    if (buyinMax != null) { aggSql += ` AND ${buyinFilterExpr} < ?`; aggParams.push(Number(buyinMax)); }
  }
  if (tId || !hasBuyinFilter) {
    aggSql += ' WHERE 1=1';
  }
  aggSql += ' AND a.street = ? GROUP BY a.player_id';
  aggParams.push(threebetStreet);
  const [aggRows] = await pool.query(aggSql, aggParams);
  const aggMap = new Map();
  for (const r of aggRows) {
    aggMap.set(r.player_id, { br: Number(r.br)||0, calls: Number(r.calls)||0, checks: Number(r.checks)||0, af_hands: Number(r.af_hands)||0 });
  }

  const result = [];
  const entries = Array.from(handsMap.entries());
  for (const [pid, hands] of entries) {
    if (restrictPlayerIds && !restrictPlayerIds.has(pid)) continue;
    const vp = vpipMap.get(pid) || 0;
    const pf = pfrMap.get(pid) || 0;
    const tbMade = tbMadeMap.get(pid) || 0;
    const tbOpp = tbOppMap.get(pid) || 0;
    const f3Opp = f3OppMap.get(pid) || 0;
    const f3Fold = f3FoldMap.get(pid) || 0;
    const agg = aggMap.get(pid) || { br: 0, calls: 0, checks: 0, af_hands: 0 };
    const denomAF = agg.calls;
    const afVal = denomAF > 0 ? +(agg.br / denomAF).toFixed(2) : (agg.br > 0 ? null : 0);
    const denomAFq = agg.br + agg.calls + agg.checks;
    const afqPct = denomAFq > 0 ? +(100 * agg.br / denomAFq).toFixed(2) : 0;
    const aggAllPct = hands > 0 ? +(100 * agg.br / hands).toFixed(2) : 0; // overall aggression per all hands
    result.push({
      player_id: pid,
      name: byId.get(pid) || String(pid),
      hands,
      vpip_hands: vp,
      vpip_pct: hands ? Math.min(100, +(100 * vp / hands).toFixed(2)) : 0,
      pfr_hands: pf,
      pfr_pct: hands ? +(100 * pf / hands).toFixed(2) : 0,
      threebet_count: tbMade,
      threebet_pct: tbOpp ? +(100 * tbMade / tbOpp).toFixed(2) : 0,
      fold_to_3bet: f3Fold,
      fold_to_3bet_pct: f3Opp ? +(100 * f3Fold / f3Opp).toFixed(2) : 0,
      af: afVal,
      afq_pct: afqPct,
      af_hands: agg.af_hands,
      agg_all_pct: aggAllPct,
    });
  }
  result.sort((a,b) => b.hands - a.hands);
  return result;
}

export async function getThreeBetByPosition({ playerId, tournamentId }) {
  if (!playerId || !tournamentId) return [];

  // Determine the table size for this tournament (fallback to 9 if unknown)
  const [msRows] = await pool.query(
    `SELECT COALESCE(MAX(h.max_seats), t.max_seats, 9) AS max_seats
     FROM tournaments t
     LEFT JOIN hands h ON h.tournament_id = t.id
     WHERE t.id = ?`,
    [tournamentId]
  );
  const maxSeats = Math.max(2, Math.min(9, Number(msRows?.[0]?.max_seats || 9)));

  // Build position mapping order for this table size
  let order;
  if (maxSeats >= 9) {
    order = ['UTG','UTG+1','UTG+2','MP','HJ','CO','BTN','SB','BB'];
  } else if (maxSeats === 8) {
    order = ['UTG','UTG+1','MP','HJ','CO','BTN','SB','BB'];
  } else if (maxSeats === 7) {
    order = ['UTG','MP','HJ','CO','BTN','SB','BB'];
  } else { // 6-max or fewer (treat <=6 as 6-max map)
    order = ['UTG','MP','CO','BTN','SB','BB'];
  }

  // Use relative index from button to compute position labels
  const [rows] = await pool.query(
    `WITH player_hands AS (
       SELECT hp.hand_id, hp.player_id, hp.seat_no, h.button_seat, h.max_seats
       FROM hand_players hp
       JOIN hands h ON h.id = hp.hand_id AND h.tournament_id = ?
       WHERE hp.player_id = ?
     ),
     pos AS (
       SELECT ph.hand_id,
              CASE
                WHEN ((ph.seat_no - ph.button_seat + ph.max_seats) % ph.max_seats) = 0 THEN 'BTN'
                WHEN ((ph.seat_no - ph.button_seat + ph.max_seats) % ph.max_seats) = 1 THEN 'SB'
                WHEN ((ph.seat_no - ph.button_seat + ph.max_seats) % ph.max_seats) = 2 THEN 'BB'
                ELSE (
                  CASE
                    WHEN ${maxSeats} >= 9 THEN (
                      CASE ((ph.seat_no - ph.button_seat + ph.max_seats) % ph.max_seats)
                        WHEN 3 THEN 'UTG'
                        WHEN 4 THEN 'UTG+1'
                        WHEN 5 THEN 'UTG+2'
                        WHEN 6 THEN 'MP'
                        WHEN 7 THEN 'HJ'
                        WHEN 8 THEN 'CO'
                        ELSE 'CO'
                      END
                    )
                    WHEN ${maxSeats} = 8 THEN (
                      CASE ((ph.seat_no - ph.button_seat + ph.max_seats) % ph.max_seats)
                        WHEN 3 THEN 'UTG'
                        WHEN 4 THEN 'UTG+1'
                        WHEN 5 THEN 'MP'
                        WHEN 6 THEN 'HJ'
                        WHEN 7 THEN 'CO'
                        ELSE 'CO'
                      END
                    )
                    WHEN ${maxSeats} = 7 THEN (
                      CASE ((ph.seat_no - ph.button_seat + ph.max_seats) % ph.max_seats)
                        WHEN 3 THEN 'UTG'
                        WHEN 4 THEN 'MP'
                        WHEN 5 THEN 'HJ'
                        WHEN 6 THEN 'CO'
                        ELSE 'CO'
                      END
                    )
                    ELSE (
                      CASE ((ph.seat_no - ph.button_seat + ph.max_seats) % ph.max_seats)
                        WHEN 3 THEN 'UTG'
                        WHEN 4 THEN 'MP'
                        WHEN 5 THEN 'CO'
                        ELSE 'CO'
                      END
                    )
                  END
                )
              END AS position
       FROM player_hands ph
     ),
     threebet AS (
       SELECT ph.hand_id,
              EXISTS (
                SELECT 1 FROM actions a
                WHERE a.hand_id = ph.hand_id AND a.player_id = ? AND a.street='PREFLOP' AND a.action_type='RAISE' AND EXISTS (
                  SELECT 1 FROM actions a2
                  WHERE a2.hand_id = a.hand_id AND a2.street = 'PREFLOP' AND a2.action_type='RAISE' AND a2.action_order < a.action_order
                )
              ) AS did_threebet
       FROM player_hands ph
     )
     SELECT p.position AS position,
            COUNT(*) AS hands,
            SUM(CASE WHEN t.did_threebet THEN 1 ELSE 0 END) AS threebets
     FROM pos p
     JOIN threebet t ON t.hand_id = p.hand_id
     GROUP BY p.position`,
    [tournamentId, playerId, playerId]
  );

  const byPos = new Map(rows.map(r => [r.position, { hands: Number(r.hands || 0), threebets: Number(r.threebets || 0) }]));
  const result = order.map(pos => {
    const m = byPos.get(pos) || { hands: 0, threebets: 0 };
    const pct = m.hands ? +(100 * m.threebets / m.hands).toFixed(2) : 0;
    return { position: pos, hands: m.hands, threebets: m.threebets, pct };
  });
  return result;
}



export async function getCurrentTable(tournamentId) {
  if (!tournamentId) return null;
  const [handsRows] = await pool.query(
    'SELECT id, max_seats, button_seat, board_flop, board_turn, board_river FROM hands WHERE tournament_id = ? ORDER BY started_at DESC LIMIT 1',
    [tournamentId]
  );
  if (!handsRows.length) return null;
  const hand = handsRows[0];
  const handId = hand.id;

  const [playersRows] = await pool.query(
    `SELECT hp.player_id, p.name, hp.seat_no, hp.is_button
     FROM hand_players hp
     JOIN players p ON p.id = hp.player_id
     WHERE hp.hand_id = ?
     ORDER BY hp.seat_no ASC`,
    [handId]
  );

  const [blindRows] = await pool.query(
    `SELECT player_id, action_type FROM actions WHERE hand_id = ? AND action_type IN ('POSTS_SB','POSTS_BB')`,
    [handId]
  );
  const sbSet = new Set(blindRows.filter(r => r.action_type === 'POSTS_SB').map(r => r.player_id));
  const bbSet = new Set(blindRows.filter(r => r.action_type === 'POSTS_BB').map(r => r.player_id));

  const players = playersRows.map(r => ({
    player_id: r.player_id,
    name: r.name,
    seat_no: r.seat_no,
    is_button: !!r.is_button,
    is_sb: sbSet.has(r.player_id),
    is_bb: bbSet.has(r.player_id),
  }));

  return {
    tournament_id: tournamentId,
    hand_id: handId,
    max_seats: hand.max_seats,
    button_seat: hand.button_seat,
    board: {
      flop: hand.board_flop || null,
      turn: hand.board_turn || null,
      river: hand.board_river || null,
    },
    players,
  };
}


export async function getPlayerChipsSeries({ tournamentId, playerId }) {
  if (!tournamentId || !playerId) return [];
  const sql = `
    WITH cards AS (
      SELECT hc.hand_id, hc.player_id, hc.card1, hc.card2,
             ROW_NUMBER() OVER (
               PARTITION BY hc.hand_id, hc.player_id
               ORDER BY CASE hc.revealed_by WHEN 'DEALT' THEN 2 WHEN 'SHOWDOWN' THEN 1 ELSE 0 END DESC
             ) AS rn
      FROM hole_cards hc
    )
    SELECT h.id AS hand_id,
           h.started_at,
           hp.stack_start,
           c.card1,
           c.card2
    FROM hand_players hp
    JOIN hands h ON h.id = hp.hand_id AND h.tournament_id = ?
    LEFT JOIN cards c ON c.hand_id = h.id AND c.player_id = hp.player_id AND c.rn = 1
    WHERE hp.player_id = ?
    ORDER BY h.started_at ASC`;
  const [rows] = await pool.query(sql, [Number(tournamentId), Number(playerId)]);
  return rows.map(r => ({
    hand_id: Number(r.hand_id),
    started_at: r.started_at,
    stack_start: Number(r.stack_start),
    card1: r.card1 || null,
    card2: r.card2 || null,
  }));
}
