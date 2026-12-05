import assert from 'node:assert/strict';
import { buildTotSet, isTotSet } from '../src/trickOrTrade.ts';
import { allCards, cardVariants } from '../src/collection.ts';

const set = buildTotSet({
  id: 'tot2023',
  year: 2023,
  name: 'Trick or Trade 2023',
  releaseDate: '2023-09-01',
  cards: [
    { productId: 515647, name: 'Phantump', number: '016/196', rarity: 'Common', pokemon: true, usd: 0.4 },
    { productId: 515648, name: 'Trevenant', number: '017/196', rarity: 'Holo Rare', pokemon: true, usd: 1.2 },
  ],
});
assert.ok(isTotSet('tot2023') && !isTotSet('sv01'));
assert.equal(set.cards.length, 2);
assert.equal(set.cards[0].imageFull, 'https://tcgplayer-cdn.tcgplayer.com/product/515647_400w.jpg');
assert.equal(set.cards[1].rarity, 'Rara Holo');
// uma só versão por carta (a carimbada), contada como a versão base
for (const c of allCards(set)) {
  const vs = cardVariants(set, c);
  assert.equal(vs.length, 1, `${c.name}: ${vs.map((v) => v.label).join(', ')}`);
}
console.log('OK: Trick or Trade como coleção (uma versão por carta)');
