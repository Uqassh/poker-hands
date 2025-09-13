import { parsePokerStarsText } from './pokerstars.js';

// Construct a minimal 2-hand PokerStars-like text, first header prefixed with BOM
const bom = '\uFEFF';
const header1 = `${bom}PokerStars Hand #1234567890: Tournament #555555, $10+$1 USD Hold'em No Limit - Level I (10/20) - 2025/09/03 19:09:00`;
const table1 = "Table 'Alpha' 9-max Seat #3 is the button";
const seats1 = [
  'Seat 1: Player1 (1500 in chips)',
  'Seat 2: Player2 (1500 in chips)',
  'Seat 3: Player3 (1500 in chips)',
];
const actions1 = [
  '*** HOLE CARDS ***',
  'Player1: posts small blind 10',
  'Player2: posts big blind 20',
  'Dealt to Player3 [As Kd]',
  'Player3: raises 40 to 60',
  '*** FLOP *** [2h 3c 7s]',
  '*** TURN *** [2h 3c 7s] [9d]',
  '*** RIVER *** [2h 3c 7s 9d] [Jh]',
  '*** SUMMARY ***',
  'Total pot 0 | Rake 0',
];

const header2 = "PokerStars Hand #1234567891: Tournament #555555, $10+$1 USD Hold'em No Limit - Level I (10/20) - 2025/09/03 19:12:00";
const table2 = "Table 'Alpha' 9-max Seat #4 is the button";
const seats2 = [
  'Seat 1: Player1 (1500 in chips)',
  'Seat 2: Player2 (1500 in chips)',
  'Seat 4: Player4 (1500 in chips)',
];
const actions2 = [
  '*** HOLE CARDS ***',
  'Player1: posts small blind 10',
  'Player2: posts big blind 20',
  'Dealt to Player4 [Qh Qc]',
  'Player4: raises 40 to 60',
  '*** FLOP *** [2h 3c 7s]',
  '*** SUMMARY ***',
  'Total pot 0 | Rake 0',
];

const text = [
  header1,
  table1,
  ...seats1,
  ...actions1,
  header2,
  table2,
  ...seats2,
  ...actions2,
].join('\n');

const hands = parsePokerStarsText(text);
console.log('Parsed hands:', hands.length);
if (hands.length !== 2) {
  console.error('Expected 2 hands parsed with BOM on first header, got', hands.length);
  process.exit(1);
}
console.log('OK: BOM handling fixed.');
