// Trick or Trade (Halloween): coleções de cada ano montadas a partir do catálogo do TCGplayer.
// O banco de cartas (TCGdex) não tem o Trick or Trade como expansão (as cartas são reimpressões com carimbo
// de abóbora). O robô diário (scripts/booster-prices.mjs) publica public/trick-or-trade.json com a lista de
// cartas de cada ano, a foto da carta carimbada e o preço de mercado; o app lê esse arquivo.
import type { SetSummary, StoredCard, StoredSet } from './api';
import { kvReadJson, kvWriteJson } from './kv';
import type { SetPrices } from './prices';
import { WEB_URL } from './sync/config';
import { rarityPt, variantKey } from './variants';
import type { ApiVariantDetailed } from './variants';

export interface TotCard {
  productId: number;
  name: string;
  /** número da carta original, ex.: "057/198" */
  number: string;
  rarity: string | null;
  pokemon: boolean;
  usd: number | null;
}
export interface TotSet {
  id: string;
  year: number;
  name: string;
  releaseDate: string;
  cards: TotCard[];
}
interface TotFile {
  updatedAt: string;
  sets: TotSet[];
}

export const TOT_STAMP = 'trick-or-trade';
export const isTotSet = (id: string) => /^tot20\d\d$/.test(id);
/** Anos conhecidos (aparecem na busca mesmo antes de baixar o arquivo). */
const KNOWN_YEARS = [2024, 2023, 2022];
const CACHE = 'trick_or_trade.json';

export const totSummary = (year: number, total = 0): SetSummary => ({
  id: `tot${year}`,
  nameEn: `Trick or Trade ${year}`,
  namePt: `Trick or Trade ${year} (Halloween)`,
  total,
  official: total || undefined,
});

/** Para a lista de expansões: um item por ano. */
export function totSummaries(): SetSummary[] {
  const f = kvReadJson<TotFile>(CACHE);
  const years = new Set([...(f?.sets ?? []).map((s) => s.year), ...KNOWN_YEARS]);
  return [...years].sort((a, b) => b - a).map((y) => totSummary(y, f?.sets.find((s) => s.year === y)?.cards.length ?? 0));
}

/** Arquivo publicado pelo robô (guardado no aparelho; busca de novo após 1 dia). */
export async function loadTotFile(force = false): Promise<TotFile> {
  const hit = kvReadJson<TotFile & { fetchedAt?: string }>(CACHE);
  if (hit && !force && hit.fetchedAt && Date.now() - new Date(hit.fetchedAt).getTime() < 86400000) return hit;
  try {
    const r = await fetch(`${WEB_URL}/trick-or-trade.json?d=${new Date().toISOString().slice(0, 10)}`);
    if (!r.ok) throw new Error(`Trick or Trade ${r.status}`);
    const j = (await r.json()) as TotFile;
    kvWriteJson(CACHE, { ...j, fetchedAt: new Date().toISOString() });
    return j;
  } catch (e) {
    if (hit) return hit;
    throw e;
  }
}

/** Uma só versão por carta: a carimbada (holo quando a raridade é holo). */
export const totVariant = (c: Pick<TotCard, 'rarity'>): ApiVariantDetailed => ({
  type: /holo/i.test(c.rarity ?? '') ? 'holo' : 'normal',
  stamp: [TOT_STAMP],
});
export const totImage = (productId: number) => `https://tcgplayer-cdn.tcgplayer.com/product/${productId}_400w.jpg`;

/** Monta a coleção do ano no mesmo formato das expansões. */
export function buildTotSet(t: TotSet): StoredSet {
  const cards: StoredCard[] = t.cards.map((c) => ({
    id: `${t.id}-${c.productId}`,
    localId: c.number,
    name: c.name,
    nameEn: c.name,
    imageFull: totImage(c.productId),
    rarity: rarityPt(c.rarity ?? undefined) ?? c.rarity ?? undefined,
    category: c.pokemon ? 'Pokemon' : 'Trainer',
    raw: [totVariant(c)],
  }));
  return {
    schema: 2,
    id: t.id,
    isPromoSet: false,
    ignoredStamps: [TOT_STAMP],
    namePt: `Trick or Trade ${t.year} (Halloween)`,
    nameEn: t.name,
    serieName: 'Trick or Trade',
    releaseDate: t.releaseDate,
    code: 'TOT',
    official: cards.length,
    cards,
    fetchedAt: new Date().toISOString(),
  };
}

export async function fetchTotSet(id: string): Promise<StoredSet> {
  const f = await loadTotFile(true);
  const t = f.sets.find((s) => s.id === id);
  if (!t) throw new Error('Trick or Trade: ano não encontrado no catálogo do TCGplayer.');
  return buildTotSet(t);
}

/** Preços (TCGplayer, US$) no formato das outras coleções. */
export async function fetchTotPrices(set: StoredSet): Promise<SetPrices> {
  const f = await loadTotFile();
  const t = f.sets.find((s) => s.id === set.id);
  const cards: SetPrices['cards'] = {};
  const names: Record<string, string> = {};
  for (const c of t?.cards ?? []) {
    const id = `${set.id}-${c.productId}`;
    names[id] = c.name;
    if (c.usd) cards[id] = { [variantKey(totVariant(c))]: { tcg: c.usd } };
  }
  return { fetchedAt: new Date().toISOString(), names, cards };
}

const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
const numKey = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^([A-Z]*)0+(?=\d)/, '$1');

/** Cartas de um ano do Trick or Trade cujo nome contém o nome do Pokémon. */
export async function totCardsOf(setId: string, pokemonName: string): Promise<TotCard[]> {
  const f = await loadTotFile();
  const t = f.sets.find((s) => s.id === setId);
  const n = norm(pokemonName);
  return (t?.cards ?? []).filter((c) => norm(c.name).includes(n));
}

/**
 * Carta original (da expansão de onde veio a reimpressão) de uma carta do Trick or Trade.
 * Número impresso "054/162": mesmo número, coleção com 162 cartas oficiais e nome igual.
 */
export function matchTotOriginal<C extends { setId: string; localId: string; name: string }>(
  tot: Pick<TotCard, 'name' | 'number'>,
  cands: C[],
  officialOf: (setId: string) => number | undefined,
): C | undefined {
  const [num, total] = tot.number.split('/').map((x) => x.trim());
  const tn = norm(tot.name);
  const same = cands.filter((c) => {
    const cn = norm(c.name);
    return numKey(c.localId) === numKey(num) && cn && (tn.startsWith(cn) || cn.startsWith(tn));
  });
  if (!total) return same.length === 1 ? same[0] : undefined;
  const exact = same.filter((c) => officialOf(c.setId) === Number(total));
  if (exact.length) return exact[0];
  const unknown = same.filter((c) => officialOf(c.setId) === undefined);
  return unknown.length === 1 ? unknown[0] : undefined;
}
