import assert from 'node:assert/strict';
import { countRemoved, restoreMissing, summarize } from '../src/sync/snapshots.ts';

const before = {
  version: 1,
  collections: [{ setId: 'sv01' }, { setId: 'swsh1' }],
  owned: { sv01: { 'a#n': 'BR' }, swsh1: { 'b#n': 'BR', 'c#n': 'JP' } },
  specials: [{ uid: 'pokemon-25', cards: [{ uid: 'p1' }, { uid: 'p2' }] }],
  boosters: [{ uid: 'b1' }],
  pokedex: { '25': [{ uid: 'x1' }] },
};
const after = { version: 1, collections: [{ setId: 'sv01' }, { setId: 'me01' }], owned: { sv01: { 'a#n': 'BR', 'z#n': 'BR' } }, specials: [{ uid: 'pokemon-25', cards: [{ uid: 'p1' }] }], boosters: [{ uid: 'b1' }], pokedex: {} };
assert.equal(countRemoved(before, after), 1 + 2 + 1 + 1); // swsh1, 2 cartas marcadas, carta especial p2, pokédex x1
assert.equal(countRemoved(after, after), 0);
const back: any = restoreMissing(after, before);
assert.deepEqual(back.collections.map((c: any) => c.setId).sort(), ['me01', 'sv01', 'swsh1']); // o novo (me01) continua
assert.equal(back.owned.sv01['z#n'], 'BR');
assert.equal(back.owned.swsh1['c#n'], 'JP');
assert.deepEqual(back.specials[0].cards.map((c: any) => c.uid).sort(), ['p1', 'p2']);
assert.equal(back.pokedex['25'].length, 1);
assert.equal(summarize(back).owned, 4);
console.log('OK: versões guardadas e recuperação do que sumiu');

// cartas da Pokédex de antes do campo de país ficam no Brasil; as que já têm país não mudam
{
  const { withPokedexCountry } = await import('../src/pokedexCountry.ts');
  const l = withPokedexCountry<any>({ 25: [{ uid: 'a' }, { uid: 'b', country: 'JP' }] })[25];
  assert.equal(l[0].country, 'BR');
  assert.equal(l[1].country, 'JP');
  const same = { 1: [{ uid: 'c', country: 'BR' }] };
  assert.equal(withPokedexCountry(same), same);
  console.log('OK país padrão da Pokédex = Brasil');
}
