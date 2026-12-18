import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { cloudConfigured } from './sync/config';
import { CloudError, lastSyncedAt, loadSession, signIn, signOut, syncNow } from './sync/cloud';
import { deepEqual, merge3 } from './sync/merge';
import type { StoredSet } from './api';
import { allVariants, cardVariants, ownedKey } from './collection';
import { canonicalOwnedKey, makeOwnedResolver } from './ownedKeys';
import type { OwnedResolver } from './ownedKeys';
import type { SetMode, SetPrefs } from './collection';
import { deleteSetPrices } from './prices';
import { AppData, CollectionEntry, dataSavedAt, deleteSet, loadData, loadSet, normalizeData, PokedexCard, saveData, saveSet } from './storage';
import { countRemoved, dailySnapshot, restoreMissing, saveSnapshot } from './sync/snapshots';
import type { BoosterEntry, SpecialCard, SpecialCollection } from './storage';
import { DEFAULT_COUNTRY } from './countries';
import { ApiVariantDetailed, variantKey } from './variants';

export { ownedKey };

interface Store {
  data: AppData;
  isOwned: (setId: string, key: string) => boolean;
  /** país da carta que eu tenho (undefined = não tenho) */
  ownedCountry: (setId: string, key: string) => string | undefined;
  /** quando marquei a carta (ISO); undefined = marcada antes de existir o registro */
  ownedSince: (setId: string, key: string) => string | undefined;
  setCountry: (setId: string, key: string, country: string) => void;
  setOwned: (setId: string, keys: string[], value: boolean) => void;
  toggleOwned: (setId: string, key: string) => void;
  upsertCollection: (set: StoredSet) => void;
  removeCollection: (setId: string) => void;
  addCustomVariant: (setId: string, cardId: string, v: ApiVariantDetailed) => void;
  removeCustomVariant: (setId: string, cardId: string, key: string) => void;
  setRarityFilter: (setId: string, rarities: string[]) => void;
  setCategoryFilter: (setId: string, categories: string[]) => void;
  setCardSort: (setId: string, sort: string) => void;
  /** preferências da coleção (modo, variações incluídas/ocultadas, adicionadas à mão) */
  prefsFor: (setId: string) => SetPrefs;
  setSetMode: (setId: string, mode: SetMode) => void;
  includeVariant: (setId: string, key: string) => void;
  excludeVariant: (setId: string, key: string) => void;
  /** oculta várias variações de uma vez (as que estão na tela) */
  excludeVariants: (setId: string, keys: string[]) => void;
  /** volta a mostrar todas as variações ocultas da coleção */
  restoreExcluded: (setId: string) => void;
  /** liga/desliga a foto em inglês de uma carta (quando a em português está errada) */
  toggleEnglishImage: (setId: string, cardId: string) => void;
  setHomeSort: (sort: string) => void;
  addPokedexCard: (dexId: number, card: Omit<PokedexCard, 'uid' | 'addedAt'>) => void;
  removePokedexCard: (dexId: number, uid: string) => void;
  setPokedexCardCountry: (dexId: number, uid: string, country: string) => void;
  setPokedexFilters: (f: { categories?: string[]; rarities?: string[] }) => void;
  /** Coleções Especiais */
  addSpecial: (col: Omit<SpecialCollection, 'createdAt' | 'cards'>) => void;
  removeSpecial: (uid: string) => void;
  renameSpecial: (uid: string, name: string) => void;
  addSpecialCard: (uid: string, card: Omit<SpecialCard, 'uid' | 'addedAt'>) => void;
  removeSpecialCard: (uid: string, cardUid: string) => void;
  setSpecialCardCountry: (uid: string, cardUid: string, country: string) => void;
  setSpecialFilters: (uid: string, f: { view?: 'tenho' | 'todas'; country?: string; collapsed?: string[] }) => void;
  /** Boosters */
  addBooster: (b: Omit<BoosterEntry, 'uid' | 'addedAt'>) => void;
  removeBooster: (uid: string) => void;
  setBoosterCountry: (uid: string, country: string) => void;
  setBoostersSort: (sort: string) => void;
  /** recolhe/mostra as imagens de uma expansão na aba Boosters */
  toggleBoosterSet: (setId: string) => void;
  setBoostersCollapsed: (setIds: string[]) => void;
  setBoosterInnerSort: (setId: string, sort: string) => void;
  /** país padrão ao marcar uma carta (Configurações) */
  defaultCountry: string;
  setDefaultCountry: (code: string) => void;
  setHomeView: (view: 'grade' | 'lista') => void;
  toggleEra: (era: string) => void;
  patchCollection: (setId: string, fields: Partial<CollectionEntry>) => void;
  reload: () => void;
  /** sincronização com a nuvem */
  cloud: CloudState;
  cloudSignIn: (email: string, password: string, create: boolean) => Promise<void>;
  cloudSignOut: () => void;
  cloudSyncNow: () => Promise<void>;
  restoreSnapshot: (snapshotData: unknown) => void;
}

export interface CloudState {
  configured: boolean;
  email?: string;
  syncing: boolean;
  lastSync?: string;
  error?: string;
}

// ---------- marcações com chaves antigas (ver ownedKeys.ts) ----------
const resolvers = new Map<string, { owned: unknown; set: unknown; custom: unknown; r: OwnedResolver }>();
function resolveOwned(d: AppData, setId: string, key: string): string | undefined {
  const o = d.owned[setId];
  if (!o) return undefined;
  if (o[key] !== undefined) return key;
  const set = loadSet(setId);
  const custom = d.custom[setId];
  let hit = resolvers.get(setId);
  if (!hit || hit.owned !== o || hit.set !== set || hit.custom !== custom) {
    const ign = new Set(set?.ignoredStamps ?? []);
    let byId: Map<string, StoredSet['cards'][number]> | null = null;
    const card = (id: string) => {
      if (!set) return undefined;
      byId ??= new Map(set.cards.map((c) => [c.id, c]));
      return byId.get(id);
    };
    hit = {
      owned: o,
      set,
      custom,
      r: makeOwnedResolver(
        o,
        ign,
        (id) => {
          const c = card(id);
          const v = set && c ? cardVariants(set, c, { mode: 'principal', custom })[0] : undefined;
          return v ? ownedKey(id, v.key) : undefined;
        },
        (id) => {
          const c = card(id);
          return new Set(set && c ? allVariants(set, c, custom).map((v) => canonicalOwnedKey(ownedKey(id, v.key), ign)) : []);
        },
      ),
    };
    resolvers.set(setId, hit);
  }
  return hit.r.resolve(key);
}

const Ctx = createContext<Store | null>(null);

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [data, setData] = useState<AppData>(() => loadData());
  const first = useRef(true);

  // grava no celular a cada alteração (agrupando toques rápidos)
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const t = setTimeout(() => {
      try {
        saveData(data);
      } catch (e) {
        console.warn('Falha ao salvar', e);
      }
    }, 250);
    return () => clearTimeout(t);
  }, [data]);

  const owned = data.owned;
  const isOwned = useCallback((setId: string, key: string) => resolveOwned(data, setId, key) !== undefined, [owned, data.custom]); // eslint-disable-line react-hooks/exhaustive-deps
  const ownedCountry = useCallback((setId: string, key: string) => {
    const k = resolveOwned(data, setId, key);
    return k === undefined ? undefined : owned[setId]?.[k];
  }, [owned, data.custom]); // eslint-disable-line react-hooks/exhaustive-deps
  const ownedSince = useCallback((setId: string, key: string) => data.ownedAt?.[setId]?.[resolveOwned(data, setId, key) ?? key], [data.ownedAt, owned]); // eslint-disable-line react-hooks/exhaustive-deps

  // registra data e hora ao marcar e apaga ao desmarcar
  const stampOwned = (d: AppData, setId: string, cur: Record<string, string>): AppData['ownedAt'] => {
    const prev = d.ownedAt?.[setId] ?? {};
    const now = new Date().toISOString();
    const next: Record<string, string> = {};
    for (const k of Object.keys(cur)) next[k] = prev[k] ?? (d.owned[setId]?.[k] ? '' : now);
    for (const k of Object.keys(next)) if (!next[k]) delete next[k];
    return { ...(d.ownedAt ?? {}), [setId]: next };
  };

  // marcar = país padrão das Configurações (Brasil, se não escolheu outro); quem já tem país mantém o seu
  const setOwned = useCallback((setId: string, keys: string[], value: boolean) => {
    setData((d) => {
      const cur = { ...(d.owned[setId] ?? {}) };
      for (const k of keys) {
        const have = resolveOwned(d, setId, k);
        if (value) {
          if (have === undefined) cur[k] = d.settings?.defaultCountry ?? DEFAULT_COUNTRY;
        } else {
          delete cur[k];
          if (have !== undefined) delete cur[have];
        }
      }
      return { ...d, owned: { ...d.owned, [setId]: cur }, ownedAt: stampOwned(d, setId, cur) };
    });
  }, []);

  const toggleOwned = useCallback((setId: string, key: string) => {
    setData((d) => {
      const cur = { ...(d.owned[setId] ?? {}) };
      const have = resolveOwned(d, setId, key);
      if (have !== undefined) delete cur[have];
      else cur[key] = d.settings?.defaultCountry ?? DEFAULT_COUNTRY;
      return { ...d, owned: { ...d.owned, [setId]: cur }, ownedAt: stampOwned(d, setId, cur) };
    });
  }, []);

  const setCountry = useCallback((setId: string, key: string, country: string) => {
    setData((d) => {
      const cur = { ...(d.owned[setId] ?? {}), [resolveOwned(d, setId, key) ?? key]: country };
      return { ...d, owned: { ...d.owned, [setId]: cur }, ownedAt: stampOwned(d, setId, cur) };
    });
  }, []);

  const upsertCollection = useCallback((set: StoredSet) => {
    saveSet(set);
    setData((d) => {
      const prev = d.collections.find((c) => c.setId === set.id);
      const entry: CollectionEntry = {
        ...prev,
        setId: set.id,
        namePt: set.namePt,
        nameEn: set.nameEn,
        logo: set.logo,
        symbol: set.symbol,
        // data corrigida à mão tem prioridade sobre a da fonte de dados
        releaseDate: prev?.releaseDateManual ? prev.releaseDate : set.releaseDate,
        serieName: set.serieName,
        code: set.code ?? prev?.code,
        addedAt: prev?.addedAt ?? new Date().toISOString(),
        totalCards: set.cards.length,
      };
      // As marcações NÃO são apagadas quando a fonte de cartas muda os dados da expansão: outro aparelho
      // (com os dados antigos) pode estar usando a chave antiga, e ela continua valendo (ver ownedKeys.ts).
      const others = d.collections.filter((c) => c.setId !== set.id);
      return { ...d, collections: [entry, ...others] };
    });
  }, []);

  const removeCollection = useCallback((setId: string) => {
    deleteSet(setId);
    deleteSetPrices(setId);
    setData((d) => {
      const owned = { ...d.owned };
      const custom = { ...d.custom };
      const filters = { ...d.filters };
      delete owned[setId];
      delete custom[setId];
      delete filters[setId];
      return { ...d, collections: d.collections.filter((c) => c.setId !== setId), owned, custom, filters };
    });
  }, []);

  const addCustomVariant = useCallback((setId: string, cardId: string, v: ApiVariantDetailed) => {
    setData((d) => {
      const forSet = { ...(d.custom[setId] ?? {}) };
      const list = forSet[cardId] ?? [];
      if (list.some((x) => variantKey(x) === variantKey(v))) return d;
      forSet[cardId] = [...list, v];
      return { ...d, custom: { ...d.custom, [setId]: forSet } };
    });
  }, []);

  const removeCustomVariant = useCallback((setId: string, cardId: string, key: string) => {
    setData((d) => {
      const forSet = { ...(d.custom[setId] ?? {}) };
      forSet[cardId] = (forSet[cardId] ?? []).filter((x) => variantKey(x) !== key);
      const owned = { ...(d.owned[setId] ?? {}) };
      delete owned[ownedKey(cardId, key)];
      return { ...d, custom: { ...d.custom, [setId]: forSet }, owned: { ...d.owned, [setId]: owned } };
    });
  }, []);

  const setRarityFilter = useCallback((setId: string, rarities: string[]) => {
    setData((d) => ({ ...d, filters: { ...d.filters, [setId]: { ...d.filters[setId], rarities } } }));
  }, []);

  const setCategoryFilter = useCallback((setId: string, categories: string[]) => {
    setData((d) => ({ ...d, filters: { ...d.filters, [setId]: { ...d.filters[setId], categories } } }));
  }, []);

  const prefsMap = data.prefs;
  const customMap = data.custom;
  const prefsFor = useCallback(
    (setId: string): SetPrefs => ({ custom: customMap[setId], ...(prefsMap?.[setId] ?? {}) }),
    [prefsMap, customMap],
  );
  const updPrefs = (setId: string, f: (p: NonNullable<AppData['prefs']>[string]) => NonNullable<AppData['prefs']>[string]) =>
    setData((d) => ({ ...d, prefs: { ...(d.prefs ?? {}), [setId]: f({ ...(d.prefs?.[setId] ?? {}) }) } }));
  const setSetMode = useCallback((setId: string, mode: SetMode) => updPrefs(setId, (p) => ({ ...p, mode })), []); // eslint-disable-line react-hooks/exhaustive-deps
  // incluir: tira das ocultadas; se não estava oculta, entra como extra incluída
  const includeVariant = useCallback(
    (setId: string, key: string) =>
      updPrefs(setId, (p) =>
        (p.excluded ?? []).includes(key)
          ? { ...p, excluded: p.excluded!.filter((k) => k !== key) }
          : { ...p, included: [...new Set([...(p.included ?? []), key])] },
      ),
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // ocultar: tira das incluídas; se fazia parte da coleção pela regra, vai para as ocultadas
  const excludeVariant = useCallback(
    (setId: string, key: string) =>
      updPrefs(setId, (p) =>
        (p.included ?? []).includes(key)
          ? { ...p, included: p.included!.filter((k) => k !== key) }
          : { ...p, excluded: [...new Set([...(p.excluded ?? []), key])] },
      ),
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const excludeVariants = useCallback(
    (setId: string, keys: string[]) =>
      updPrefs(setId, (p) => {
        const ks = new Set(keys);
        const included = (p.included ?? []).filter((k) => !ks.has(k));
        const wasIncluded = new Set(p.included ?? []);
        // as que eram extras incluídas só saem das incluídas; as demais vão para as ocultas
        const toExclude = keys.filter((k) => !wasIncluded.has(k));
        return { ...p, included, excluded: [...new Set([...(p.excluded ?? []), ...toExclude])] };
      }),
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const toggleEnglishImage = useCallback(
    (setId: string, cardId: string) =>
      updPrefs(setId, (p) => {
        const cur = new Set(p.imageEn ?? []);
        cur.has(cardId) ? cur.delete(cardId) : cur.add(cardId);
        return { ...p, imageEn: [...cur] };
      }),
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const restoreExcluded = useCallback((setId: string) => updPrefs(setId, (p) => ({ ...p, excluded: [] })), []); // eslint-disable-line react-hooks/exhaustive-deps
  const setCardSort = useCallback((setId: string, sort: string) => {
    setData((d) => ({ ...d, filters: { ...d.filters, [setId]: { ...d.filters[setId], sort } } }));
  }, []);
  const addPokedexCard = useCallback((dexId: number, card: Omit<PokedexCard, 'uid' | 'addedAt'>) => {
    const entry: PokedexCard = { ...card, uid: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, addedAt: new Date().toISOString() };
    setData((d) => ({ ...d, pokedex: { ...(d.pokedex ?? {}), [dexId]: [...(d.pokedex?.[dexId] ?? []), entry] } }));
  }, []);
  const removePokedexCard = useCallback((dexId: number, uid: string) => {
    setData((d) => ({ ...d, pokedex: { ...(d.pokedex ?? {}), [dexId]: (d.pokedex?.[dexId] ?? []).filter((c) => c.uid !== uid) } }));
  }, []);
  const setPokedexCardCountry = useCallback((dexId: number, uid: string, country: string) => {
    setData((d) => ({
      ...d,
      pokedex: { ...(d.pokedex ?? {}), [dexId]: (d.pokedex?.[dexId] ?? []).map((c) => (c.uid === uid ? { ...c, country } : c)) },
    }));
  }, []);
  const setPokedexFilters = useCallback(
    (f: { categories?: string[]; rarities?: string[] }) => setData((d) => ({ ...d, pokedexFilters: { ...d.pokedexFilters, ...f } })),
    [],
  );
  const updSpecial = (uid: string, f: (c: SpecialCollection) => SpecialCollection) =>
    setData((d) => ({ ...d, specials: (d.specials ?? []).map((c) => (c.uid === uid ? f(c) : c)) }));
  const addSpecial = useCallback((col: Omit<SpecialCollection, 'createdAt' | 'cards'>) => {
    setData((d) =>
      (d.specials ?? []).some((c) => c.uid === col.uid)
        ? d
        : { ...d, specials: [...(d.specials ?? []), { ...col, createdAt: new Date().toISOString(), cards: [] }] },
    );
  }, []);
  const removeSpecial = useCallback((uid: string) => setData((d) => ({ ...d, specials: (d.specials ?? []).filter((c) => c.uid !== uid) })), []);
  const renameSpecial = useCallback((uid: string, name: string) => updSpecial(uid, (c) => ({ ...c, name })), []); // eslint-disable-line react-hooks/exhaustive-deps
  const addSpecialCard = useCallback(
    (uid: string, card: Omit<SpecialCard, 'uid' | 'addedAt'>) =>
      updSpecial(uid, (c) => ({
        ...c,
        cards: [...c.cards, { ...card, uid: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, addedAt: new Date().toISOString() }],
      })),
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const removeSpecialCard = useCallback(
    (uid: string, cardUid: string) => updSpecial(uid, (c) => ({ ...c, cards: c.cards.filter((x) => x.uid !== cardUid) })),
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const setSpecialCardCountry = useCallback(
    (uid: string, cardUid: string, country: string) =>
      updSpecial(uid, (c) => ({ ...c, cards: c.cards.map((x) => (x.uid === cardUid ? { ...x, country } : x)) })),
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const addBooster = useCallback((b: Omit<BoosterEntry, 'uid' | 'addedAt'>) => {
    const entry: BoosterEntry = { ...b, uid: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, addedAt: new Date().toISOString() };
    setData((d) => ({ ...d, boosters: [...(d.boosters ?? []), entry] }));
  }, []);
  const removeBooster = useCallback((uid: string) => setData((d) => ({ ...d, boosters: (d.boosters ?? []).filter((b) => b.uid !== uid) })), []);
  const setBoosterCountry = useCallback(
    (uid: string, country: string) => setData((d) => ({ ...d, boosters: (d.boosters ?? []).map((b) => (b.uid === uid ? { ...b, country } : b)) })),
    [],
  );
  const setBoostersSort = useCallback((boostersSort: string) => setData((d) => ({ ...d, boostersSort })), []);
  const toggleBoosterSet = useCallback(
    (setId: string) =>
      setData((d) => {
        const cur = new Set(d.boostersCollapsed ?? []);
        cur.has(setId) ? cur.delete(setId) : cur.add(setId);
        return { ...d, boostersCollapsed: [...cur] };
      }),
    [],
  );
  const setBoosterInnerSort = useCallback(
    (setId: string, sort: string) => setData((d) => ({ ...d, boostersInnerSort: { ...(d.boostersInnerSort ?? {}), [setId]: sort } })),
    [],
  );
  const setBoostersCollapsed = useCallback((ids: string[]) => setData((d) => ({ ...d, boostersCollapsed: ids })), []);
  const setSpecialFilters = useCallback(
    (uid: string, f: { view?: 'tenho' | 'todas'; country?: string; collapsed?: string[] }) => updSpecial(uid, (c) => ({ ...c, ...f })),
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const setHomeSort = useCallback((homeSort: string) => setData((d) => ({ ...d, homeSort })), []);
  const defaultCountry = data.settings?.defaultCountry ?? DEFAULT_COUNTRY;
  const setDefaultCountry = useCallback(
    (code: string) => setData((d) => ({ ...d, settings: { ...d.settings, defaultCountry: code } })),
    [],
  );
  const setHomeView = useCallback((homeView: 'grade' | 'lista') => setData((d) => ({ ...d, homeView })), []);
  const toggleEra = useCallback((era: string) => {
    setData((d) => {
      const cur = new Set(d.collapsedEras ?? []);
      cur.has(era) ? cur.delete(era) : cur.add(era);
      return { ...d, collapsedEras: [...cur] };
    });
  }, []);
  const patchCollection = useCallback((setId: string, fields: Partial<CollectionEntry>) => {
    setData((d) => ({
      ...d,
      collections: d.collections.map((c) => (c.setId === setId ? { ...c, ...fields } : c)),
    }));
  }, []);

  const reload = useCallback(() => setData(loadData()), []);

  // ---------- nuvem ----------
  const [cloud, setCloud] = useState<CloudState>(() => ({
    configured: cloudConfigured(),
    email: loadSession()?.user.email,
    syncing: false,
    lastSync: lastSyncedAt(),
  }));
  const dataRef = useRef(data);
  dataRef.current = data;
  const syncing = useRef(false);
  const again = useRef(false);

  const runSync = useCallback(async () => {
    if (!cloudConfigured() || !loadSession()) return;
    if (syncing.current) {
      again.current = true;
      return;
    }
    syncing.current = true;
    setCloud((c) => ({ ...c, syncing: true }));
    try {
      do {
        again.current = false;
        const snapshot = dataRef.current;
        dailySnapshot(snapshot);
        const r = await syncNow(snapshot, (d) => saveData(normalizeData(d)), dataSavedAt());
        const merged = normalizeData(r.data);
        // se mudou algo enquanto sincronizava, junta também
        const current = dataRef.current;
        const next = current === snapshot ? merged : normalizeData(merge3(snapshot, current, merged));
        // a sincronização vai tirar itens: guarda antes a versão atual, para poder recuperar
        if (countRemoved(current, next) > 0) saveSnapshot(current, 'antes de uma sincronização que tirou itens');
        if (!deepEqual(next, current)) {
          saveData(next);
          setData(next);
        }
        if (current !== snapshot) again.current = true;
        setCloud((c) => ({ ...c, lastSync: r.syncedAt, error: undefined, email: loadSession()?.user.email }));
      } while (again.current);
    } catch (e) {
      // mostra o motivo real (ajuda a descobrir por que um aparelho parou de sincronizar)
      const detail = e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 160) : String(e).slice(0, 160);
      const msg =
        e instanceof CloudError
          ? e.message
          : /network|fetch|internet|timeout/i.test(detail)
            ? 'Sem conexão com a nuvem agora.'
            : `Erro ao sincronizar (${detail})`;
      setCloud((c) => ({ ...c, error: msg, email: loadSession()?.user.email }));
    } finally {
      syncing.current = false;
      setCloud((c) => ({ ...c, syncing: false }));
    }
  }, []);

  // envia as alterações alguns segundos depois da última mudança
  const firstSync = useRef(true);
  useEffect(() => {
    if (firstSync.current) {
      firstSync.current = false;
      return;
    }
    const t = setTimeout(runSync, 2500);
    return () => clearTimeout(t);
  }, [data, runSync]);

  // ao abrir o app, ao voltar para ele e a cada 1 minuto: busca alterações de outros aparelhos
  useEffect(() => {
    runSync();
    const sub = AppState.addEventListener('change', (st) => st === 'active' && runSync());
    const iv = setInterval(runSync, 60000);
    return () => {
      sub.remove();
      clearInterval(iv);
    };
  }, [runSync]);

  const cloudSignIn = useCallback(
    async (email: string, password: string, create: boolean) => {
      const s = await signIn(email, password, create);
      setCloud((c) => ({ ...c, email: s.user.email, error: undefined }));
      await runSync();
    },
    [runSync],
  );
  const cloudSignOut = useCallback(() => {
    signOut();
    setCloud((c) => ({ ...c, email: undefined, lastSync: undefined, error: undefined }));
  }, []);
  const cloudSyncNow = useCallback(() => runSync(), [runSync]);
  /** Junta à coleção o que só existe numa versão guardada (nada atual é apagado) e sincroniza. */
  const restoreSnapshot = useCallback((snapshotData: unknown) => {
    setData((d) => normalizeData(restoreMissing(d, snapshotData)));
  }, []);

  const value = useMemo(
    () => ({
      data,
      isOwned,
      ownedCountry,
      ownedSince,
      setCountry,
      setOwned,
      toggleOwned,
      upsertCollection,
      removeCollection,
      addCustomVariant,
      removeCustomVariant,
      setRarityFilter,
      setCategoryFilter,
      setCardSort,
      prefsFor,
      setSetMode,
      includeVariant,
      excludeVariant,
      excludeVariants,
      restoreExcluded,
      toggleEnglishImage,
      setHomeSort,
      addPokedexCard,
      removePokedexCard,
      setPokedexCardCountry,
      setPokedexFilters,
      addSpecial,
      removeSpecial,
      renameSpecial,
      addSpecialCard,
      removeSpecialCard,
      setSpecialCardCountry,
      setSpecialFilters,
      addBooster,
      removeBooster,
      setBoosterCountry,
      setBoostersSort,
      toggleBoosterSet,
      setBoostersCollapsed,
      setBoosterInnerSort,
      defaultCountry,
      setDefaultCountry,
      setHomeView,
      toggleEra,
      patchCollection,
      reload,
      cloud,
      cloudSignIn,
      cloudSignOut,
      cloudSyncNow,
      restoreSnapshot,
    }),
    [data, isOwned, ownedCountry, ownedSince, setCountry, setOwned, toggleOwned, upsertCollection, removeCollection, addCustomVariant, removeCustomVariant, setRarityFilter, setCategoryFilter, setCardSort, prefsFor, setSetMode, includeVariant, excludeVariant, excludeVariants, restoreExcluded, toggleEnglishImage, setHomeSort, addPokedexCard, removePokedexCard, setPokedexCardCountry, setPokedexFilters, addSpecial, removeSpecial, renameSpecial, addSpecialCard, removeSpecialCard, setSpecialCardCountry, setSpecialFilters, addBooster, removeBooster, setBoosterCountry, setBoostersSort, toggleBoosterSet, setBoostersCollapsed, setBoosterInnerSort, defaultCountry, setDefaultCountry, setHomeView, toggleEra, patchCollection, reload, cloud, cloudSignIn, cloudSignOut, cloudSyncNow, restoreSnapshot],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error('StoreProvider ausente');
  return s;
}
