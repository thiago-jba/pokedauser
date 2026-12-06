import assert from 'node:assert/strict';
import { matchTotOriginal } from '../src/trickOrTrade.ts';

const cands = [
  { id: 'sv05-054', setId: 'sv05', localId: '054', name: 'Gastly' },
  { id: 'sv03.5-092', setId: 'sv03.5', localId: '092', name: 'Gastly' },
  { id: 'sv01-054', setId: 'sv01', localId: '054', name: 'Gastly' },
];
const official: Record<string, number> = { sv05: 162, 'sv03.5': 165, sv01: 198 };
assert.equal(matchTotOriginal({ name: 'Gastly', number: '054/162' }, cands, (s) => official[s])?.id, 'sv05-054');
assert.equal(matchTotOriginal({ name: 'Gastly', number: '54/198' }, cands, (s) => official[s])?.id, 'sv01-054');
assert.equal(matchTotOriginal({ name: 'Gastly', number: '010/162' }, cands, (s) => official[s]), undefined);
assert.equal(matchTotOriginal({ name: 'Haunter', number: '054/162' }, cands, (s) => official[s]), undefined);
console.log('OK Trick or Trade -> carta original');
