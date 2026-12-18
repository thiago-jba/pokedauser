import assert from 'node:assert/strict';
import { canonicalOwnedKey, makeOwnedResolver } from '../src/ownedKeys.ts';

const ign = new Set(['30th-anniversary']);
assert.equal(canonicalOwnedKey('30th-001#normal||||30th-anniversary', ign), '30th-001#normal');
assert.equal(canonicalOwnedKey('x-1#holo||||30th-anniversary+pokeball', ign), 'x-1#holo||||pokeball');
assert.equal(canonicalOwnedKey('x-1#reverse', ign), 'x-1#reverse');

// Celebração de 30 Anos: marcada como "normal" (dados antigos), procurada com o carimbo da coleção
{
  const owned = { '30th-001#normal': 'BR', '30th-002#normal||||30th-anniversary': 'JP' };
  const r = makeOwnedResolver(owned, ign, () => undefined, () => new Set());
  assert.equal(r.resolve('30th-001#normal||||30th-anniversary'), '30th-001#normal');
  assert.equal(r.resolve('30th-002#normal'), '30th-002#normal||||30th-anniversary');
  assert.equal(r.resolve('30th-003#normal||||30th-anniversary'), undefined);
  // carimbo que NÃO é da coleção inteira continua sendo outra carta
  assert.equal(r.resolve('30th-001#normal||||trick-or-trade'), undefined);
}

// Coleção Clássica: base passou de Normal para Holo
{
  const owned = { 'c-001#normal': 'BR' };
  const base = (id: string) => `${id}#holo`;
  const only = makeOwnedResolver(owned, new Set(), base, () => new Set(['c-001#holo']));
  assert.equal(only.resolve('c-001#holo'), 'c-001#normal');
  // carta que tem Normal e Holo de verdade: a Holo não herda a marcação da Normal
  const both = makeOwnedResolver(owned, new Set(), (id) => `${id}#normal`, () => new Set(['c-001#holo', 'c-001#normal']));
  assert.equal(both.resolve('c-001#holo'), undefined);
  // reverse nunca vira base
  assert.equal(only.resolve('c-001#reverse'), undefined);
}
console.log('OK marcações antigas continuam valendo (chaves equivalentes)');
