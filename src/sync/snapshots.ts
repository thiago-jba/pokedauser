// Versões guardadas da coleção NESTE aparelho, para recuperar o que sumir (ex.: por um erro de sincronização).
// Guarda uma versão por dia e sempre que uma sincronização vai tirar itens da coleção.
import { kvReadJson, kvWriteJson } from '../kv';
import { merge3 } from './merge';

const FILE = 'versoes_guardadas.json';
const MAX = 15;

export interface SnapshotSummary {
  collections: number;
  owned: number;
  pokedex: number;
  specials: number;
  specialCards: number;
  boosters: number;
}
export interface Snapshot {
  at: string;
  reason: string;
  summary: SnapshotSummary;
  data: any;
}

export function summarize(d: any): SnapshotSummary {
  const owned = Object.values(d?.owned ?? {}).reduce((n: number, m: any) => n + Object.keys(m ?? {}).length, 0);
  const pokedex = Object.values(d?.pokedex ?? {}).reduce((n: number, l: any) => n + (Array.isArray(l) ? l.length : 0), 0);
  const specials = Array.isArray(d?.specials) ? d.specials : [];
  return {
    collections: (d?.collections ?? []).length,
    owned,
    pokedex,
    specials: specials.length,
    specialCards: specials.reduce((n: number, c: any) => n + (c.cards?.length ?? 0), 0),
    boosters: (d?.boosters ?? []).length,
  };
}

/** Quantos itens existem em `before` e não em `after` (coleções, cartas marcadas, Pokédex, especiais, boosters). */
export function countRemoved(before: any, after: any): number {
  let n = 0;
  const ids = (l: any[], k: string) => new Set((l ?? []).map((x) => x?.[k]));
  const a = ids(after?.collections, 'setId');
  for (const c of before?.collections ?? []) if (!a.has(c.setId)) n++;
  for (const [setId, m] of Object.entries<any>(before?.owned ?? {})) for (const k of Object.keys(m ?? {})) if (!after?.owned?.[setId]?.[k]) n++;
  for (const [dex, l] of Object.entries<any>(before?.pokedex ?? {})) {
    const u = ids(after?.pokedex?.[dex], 'uid');
    for (const c of l ?? []) if (!u.has(c.uid)) n++;
  }
  const sp = new Map((after?.specials ?? []).map((c: any) => [c.uid, c]));
  for (const c of before?.specials ?? []) {
    const other: any = sp.get(c.uid);
    if (!other) n += 1 + (c.cards?.length ?? 0);
    else {
      const u = ids(other.cards, 'uid');
      for (const x of c.cards ?? []) if (!u.has(x.uid)) n++;
    }
  }
  const b = ids(after?.boosters, 'uid');
  for (const x of before?.boosters ?? []) if (!b.has(x.uid)) n++;
  return n;
}

export function listSnapshots(): Snapshot[] {
  return kvReadJson<Snapshot[]>(FILE) ?? [];
}

export function saveSnapshot(data: any, reason: string) {
  const list = listSnapshots();
  list.unshift({ at: new Date().toISOString(), reason, summary: summarize(data), data });
  kvWriteJson(FILE, list.slice(0, MAX));
}

/** Uma versão por dia (chamado a cada sincronização). */
export function dailySnapshot(data: any) {
  const last = listSnapshots()[0];
  if (!last || Date.now() - new Date(last.at).getTime() > 20 * 3600 * 1000) saveSnapshot(data, 'cópia diária');
}

/** Junta à coleção atual tudo o que só existe na versão guardada (nada da atual é apagado). */
export function restoreMissing<T>(current: T, snapshot: any): T {
  return merge3(undefined, current, snapshot) as T;
}
