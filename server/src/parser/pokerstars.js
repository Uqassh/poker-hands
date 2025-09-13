// Minimal PokerStars tournament hand history parser (MVP)

const HEADER_RE = /^PokerStars Hand #(\d+): Tournament #(\d+),\s*([^\n]+?)\s+USD Hold'em No Limit - Level\s*([^\(]+)\((\d+)\/(\d+)\) - ([^\[]+)/;
const TABLE_RE = /^Table '([^']+)'\s+(\d+)-max Seat #(\d+) is the button/;
const SEAT_RE = /^Seat\s+(\d+):\s+([^\(]+)\s+\((\d+) in chips(?:, \$(\d+\.?\d*) bounty)?\)\s*$/;
const POST_ANTE_RE = /^(.+?): posts the ante (\d+)/;
const POST_SB_RE = /^(.+?): posts small blind (\d+)/;
const POST_BB_RE = /^(.+?): posts big blind (\d+)/;
const DEALT_RE = /^Dealt to (.+?) \[([2-9TJQKA][cdhs]) ([2-9TJQKA][cdhs])\]/;
const ACTION_FOLD_RE = /^(.+?): folds/;
const ACTION_CHECK_RE = /^(.+?): checks/;
const ACTION_CALL_RE = /^(.+?): calls (\d+)/;
const ACTION_BET_RE = /^(.+?): bets (\d+)(?: and is all-in)?/;
const ACTION_RAISE_RE = /^(.+?): raises (\d+) to (\d+)(?: and is all-in)?/;
const TIMEOUT_RE = /^(.+?) has timed out/;
const SITTING_OUT_RE = /^(.+?): is sitting out/;
const RETURNS_RE = /^(.+?) has returned/;
const FLOP_RE = /^\*\*\* FLOP \*\*\* \[([2-9TJQKA][cdhs]) ([2-9TJQKA][cdhs]) ([2-9TJQKA][cdhs])\]/;
const TURN_RE = /^\*\*\* TURN \*\*\* \[[^\]]+\] \[([2-9TJQKA][cdhs])\]/;
const RIVER_RE = /^\*\*\* RIVER \*\*\* \[[^\]]+\] \[([2-9TJQKA][cdhs])\]/;
const SUMMARY_RE = /^\*\*\* SUMMARY \*\*\*/;
const STREET_HOLE_RE = /^\*\*\* HOLE CARDS \*\*\*/;
const COLLECTED_RE = /^(.+?) collected (\d+) from pot/;
const UNCALLED_RE = /^Uncalled bet \((\d+)\) returned to (.+)/;
const SHOWS_RE = /^(.+?): shows \[([2-9TJQKA][cdhs]) ([2-9TJQKA][cdhs])\]/;
const DOESNT_SHOW_RE = /^(.+?): doesn't show hand/;
const TOTAL_POT_RE = /^Total pot (\d+) \| Rake (\d+)/;

function newHand() {
  return {
    header: null,
    table: null,
    seats: [],
    actions: [],
    board: { flop: null, turn: null, river: null },
    holeCards: [],
    ante: null,
    totalPot: null,
    rake: null,
  };
}

function pushAction(arr, street, order, player, type, amount = null, raise_to = null, info = null) {
  arr.push({ street, action_order: order, player, type, amount: amount !== null ? Number(amount) : null, raise_to: raise_to !== null ? Number(raise_to) : null, info });
}

export function parsePokerStarsText(text) {
  // Strip UTF-8 BOM if present to ensure the very first header matches
  const normText = text.replace(/^\uFEFF/, '');
  const lines = normText.split(/\r?\n/);
  const hands = [];
  let hand = null;
  let street = 'PREFLOP';
  let actionOrder = 0;

  const flushHand = () => {
    if (hand && hand.header) {
      hands.push(hand);
    }
    hand = null;
    street = 'PREFLOP';
    actionOrder = 0;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;

    const headerMatch = line.match(HEADER_RE);
    if (headerMatch) {
      // Start a new hand
      flushHand();
      hand = newHand();
      const [_, psHandId, tNum, buyins, level, sb, bb, dateStr] = headerMatch;
      const dtm = dateStr.trim().match(/(\d{4}\/\d{2}\/\d{2}) (\d{2}:\d{2}:\d{2})/);
      const startedAt = dtm ? new Date(`${dtm[1].replace(/\//g, '-') }T${dtm[2]}`) : new Date();
      hand.header = {
        psHandId: Number(psHandId),
        tournamentNumber: Number(tNum),
        buyinsRaw: buyins.trim(),
        level: level.trim(),
        sb: Number(sb),
        bb: Number(bb),
        startedAt,
      };
      continue;
    }
    if (!hand) continue;

    const tableMatch = line.match(TABLE_RE);
    if (tableMatch) {
      const [_, tableName, maxSeats, buttonSeat] = tableMatch;
      hand.table = { tableName, maxSeats: Number(maxSeats), buttonSeat: Number(buttonSeat) };
      continue;
    }

    const seatMatch = line.match(SEAT_RE);
    if (seatMatch) {
      const [_, seat_no, name, stack, bounty] = seatMatch;
      hand.seats.push({ seat: Number(seat_no), name: name.trim(), stack: Number(stack), bounty: bounty ? Number(bounty) : null });
      continue;
    }

    let m;
    if ((m = line.match(POST_ANTE_RE))) {
      const [, p, amt] = m;
      if (hand.ante == null) hand.ante = Number(amt);
      actionOrder += 1; pushAction(hand.actions, street, actionOrder, p.trim(), 'POSTS_ANTE', amt);
      continue;
    }
    if ((m = line.match(POST_SB_RE))) { actionOrder += 1; pushAction(hand.actions, street, actionOrder, m[1].trim(), 'POSTS_SB', m[2]); continue; }
    if ((m = line.match(POST_BB_RE))) { actionOrder += 1; pushAction(hand.actions, street, actionOrder, m[1].trim(), 'POSTS_BB', m[2]); continue; }

    if (STREET_HOLE_RE.test(line)) { street = 'PREFLOP'; continue; }
    if ((m = line.match(FLOP_RE))) { street = 'FLOP'; hand.board.flop = `${m[1]} ${m[2]} ${m[3]}`; continue; }
    if ((m = line.match(TURN_RE))) { street = 'TURN'; hand.board.turn = m[1]; continue; }
    if ((m = line.match(RIVER_RE))) { street = 'RIVER'; hand.board.river = m[1]; continue; }
    if (SUMMARY_RE.test(line)) { street = 'SUMMARY'; continue; }
    if ((m = line.match(TOTAL_POT_RE))) { hand.totalPot = Number(m[1]); hand.rake = Number(m[2]); continue; }

    if ((m = line.match(DEALT_RE))) { hand.holeCards.push({ player: m[1].trim(), c1: m[2], c2: m[3], by: 'DEALT' }); continue; }
    if ((m = line.match(ACTION_FOLD_RE))) { actionOrder += 1; pushAction(hand.actions, street, actionOrder, m[1].trim(), 'FOLD'); continue; }
    if ((m = line.match(ACTION_CHECK_RE))) { actionOrder += 1; pushAction(hand.actions, street, actionOrder, m[1].trim(), 'CHECK'); continue; }
    if ((m = line.match(ACTION_CALL_RE))) { actionOrder += 1; pushAction(hand.actions, street, actionOrder, m[1].trim(), 'CALL', m[2]); continue; }
    if ((m = line.match(ACTION_RAISE_RE))) { actionOrder += 1; pushAction(hand.actions, street, actionOrder, m[1].trim(), 'RAISE', m[2], m[3]); continue; }
    if ((m = line.match(ACTION_BET_RE))) { actionOrder += 1; const isAllIn = /all-in/.test(line) ? 'all-in' : null; pushAction(hand.actions, street, actionOrder, m[1].trim(), 'BET', m[2], null, isAllIn); continue; }
    if ((m = line.match(COLLECTED_RE))) { actionOrder += 1; pushAction(hand.actions, street, actionOrder, m[1].trim(), 'COLLECTED', m[2]); continue; }
    if ((m = line.match(UNCALLED_RE))) { actionOrder += 1; pushAction(hand.actions, street, actionOrder, null, 'UNCALLED_RETURN', m[1], null, `to ${m[2].trim()}`); continue; }
    if ((m = line.match(SHOWS_RE))) { hand.holeCards.push({ player: m[1].trim(), c1: m[2], c2: m[3], by: 'SHOWDOWN' }); actionOrder += 1; pushAction(hand.actions, street, actionOrder, m[1].trim(), 'SHOWS'); continue; }
    if ((m = line.match(DOESNT_SHOW_RE))) { actionOrder += 1; pushAction(hand.actions, street, actionOrder, m[1].trim(), 'DOESNT_SHOW'); continue; }
    if ((m = line.match(TIMEOUT_RE))) { actionOrder += 1; pushAction(hand.actions, street, actionOrder, m[1].trim(), 'TIMEOUT'); continue; }
    if ((m = line.match(SITTING_OUT_RE))) { actionOrder += 1; pushAction(hand.actions, street, actionOrder, m[1].trim(), 'SITS_OUT'); continue; }
    if ((m = line.match(RETURNS_RE))) { actionOrder += 1; pushAction(hand.actions, street, actionOrder, m[1].trim(), 'RETURNS'); continue; }
  }
  flushHand();
  return hands;
}
