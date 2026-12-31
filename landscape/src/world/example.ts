// An invented atlas, so that there is a place to look at before you have one. The screen always says it is an example.
import { DAY } from '../model/track.js';
import { findPlace } from './place.js';
import { FORMAT, type Thing, type Visit, type World } from './types.js';

/** name, what to remember, days since it was written down, visits as days ago (negative: it had gone) */
type Row = [string, string, number, number[]];
const REGIONS: [string, Row[]][] = [
  [
    'The new street',
    [
      ['Number 12', 'Tomás and Wren. The twins are Ada and Kit.', 58, [57, 52, 41, 20]],
      ['The man with the greyhound', 'Joaquim. The dog is called Biscuit.', 55, [54, 48, 30, 9]],
      ['Who has our spare key', 'Ilse at number 7. She is home after four.', 40, [-38, 37, 33, 21]],
      ['What Kit cannot eat', 'Walnuts, and anything fried in walnut oil.', 34, [33, 28]],
    ],
  ],
  [
    'Portuguese',
    [
      ['saudade', 'Longing for someone or something that is not here.', 60, [59, 55, 44, 23, 4]],
      ['tomorrow morning', 'amanhã de manhã', 49, [48, 45, 38, 25, 3]],
      ['to miss the bus', 'perder o autocarro', 46, [-45, -44, 40]],
      ['the day before yesterday', 'anteontem', 30, [-29, 27]],
      ['See you soon', 'Até já, if it is minutes. Até logo, if it is later today.', 12, [11, 8]],
    ],
  ],
  [
    'Chess openings',
    [
      ['Ruy López', '1. e4 e5  2. Nf3 Nc6  3. Bb5', 57, [56, 50, 38, 15]],
      ['Caro-Kann', '1. e4 c6, and then 2. d4 d5', 43, [42, 37, 26]],
      ['Queen’s Gambit', '1. d4 d5  2. c4', 41, [-40, 39, 29, 8]],
      ['King’s Indian', '1. d4 Nf6  2. c4 g6, then Bg7. Black lets White have the centre, and hits it later.', 24, [-23]],
    ],
  ],
  [
    'How orders work',
    [
      ['Where a refund goes', 'Into the ledger queue. It is picked up at two in the morning, and finance sees it the next day.', 36, [35, 31, 22, 6]],
      ['Checkout is slow', 'Look at the stock service first. Checkout waits for it.', 33, [32, 24]],
      ['Who may restart payments', 'Only whoever is on call, and only after telling support.', 21, [-20, 18]],
    ],
  ],
  [
    'From books',
    [
      ['Chesterton’s fence', 'Do not take a thing away until you know why it was put there.', 52, [51, 46, 35, 13]],
      ['The peak–end rule', 'We judge an experience by its strongest moment and its ending, hardly by how long it lasted.', 45, [44, 36]],
      ['Desire paths', 'The tracks people wear where the planners put no path.', 17, [16, 10, 2]],
    ],
  ],
];

export function exampleWorld(now: number): World {
  const things: Thing[] = [];
  REGIONS.forEach(([region, rows], r) =>
    rows.forEach(([name, detail, age, visits], i) => {
      things.push({
        id: `example-${r}-${i}`,
        name,
        detail,
        region,
        ...findPlace(things, region),
        created: now - age * DAY,
        visits: visits.map((d): Visit => [now - Math.abs(d) * DAY, d > 0 ? 1 : 0]),
      });
    }),
  );
  return { format: FORMAT, version: 1, title: 'Somebody’s atlas', things };
}
