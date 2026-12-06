import * as DocumentPicker from 'expo-document-picker';
import * as Sharing from 'expo-sharing';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, Keyboard, Modal, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useAppDimensions } from '../dimensions';
import { Alert } from '../alert';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { fetchAllSets, fetchFullSet, fetchSetInfo, SetSummary } from '../api';
import { applySavedFilters, formatPct, progress, setEntries } from '../collection';
import { CollectionRow, CollectionTile } from '../components/CollectionCards';
import { GlassShine } from '../components/Glass';
import { EvolutionPanel } from '../components/EvolutionPanel';
import { SummaryCard } from '../components/SummaryCard';
import { PokedexSummary } from '../components/PokedexSummary';
import { ValueSummary } from '../components/ValueSummary';
import { loadSpeciesCache } from '../pokedex';
import { TAB_BAR_SPACE } from '../components/TabBar';
import type { Basket } from '../evolution';
import {
  cachedRates,
  collectionValue,
  fetchSetPrices,
  fmtMoney,
  getRates,
  loadSetPrices,
  pricesAreStale,
  saveSetPrices,
  fetchCardListPrices,
  POKEDEX_PRICES_ID,
  pokedexCardPrice,
  cardListValue,
  refreshCardListPrices,
  SPECIALS_PRICES_ID,
} from '../prices';
import type { Rates } from '../prices';
import { eraPt, eraRank, HOME_SORTS, normalizeSort, sortLabel } from '../eras';
import { SetLogo } from '../components/SetLogo';
import { BusyModal, IconButton } from '../components/ui';
import { versionLabel } from '../components/UpdateBanner';
import {
  buildBackup,
  CollectionEntry,
  loadSet,
  saveSet,
  loadSetsCache,
  loadSetsCacheAnyAge,
  readBackupFile,
  restoreBackup,
  saveSetsCache,
  writeBackupFile,
} from '../storage';
import { useStore } from '../store';
import { colors } from '../theme';
import { matchesQuery } from '../variants';

export function HomeScreen({ openSet, openSettings }: { openSet: (setId: string) => void; openSettings: () => void }) {
  const insets = useSafeAreaInsets();
  const { width } = useAppDimensions();
  // quadros por linha: 2 no celular, mais em telas largas (computador/tablet)
  const homeCols = width >= 900 ? 4 : width >= 600 ? 3 : 2;
  const { data, isOwned, upsertCollection, removeCollection, reload, setHomeSort, setHomeView, toggleEra, patchCollection, prefsFor, cloud } = useStore();
  const [sortPicker, setSortPicker] = useState(false);
  const [rates, setRates] = useState<Rates | null>(() => cachedRates());
  const [pricesVersion, setPricesVersion] = useState(0);
  const [bgPrices, setBgPrices] = useState<string | null>(null);

  // Ao abrir o app: atualiza em segundo plano os preços com mais de 1 dia.
  // Isso também grava o retrato diário usado no gráfico de evolução.
  useEffect(() => {
    getRates().then((r) => r && setRates(r));
    let alive = true;
    (async () => {
      const stale = data.collections.map((c) => loadSet(c.setId)).filter((s) => s && pricesAreStale(loadSetPrices(s.id)));
      for (let i = 0; i < stale.length && alive; i++) {
        const set = stale[i]!;
        setBgPrices(`atualizando preços ${i + 1}/${stale.length}…`);
        try {
          saveSetPrices(set.id, await fetchSetPrices(set));
          if (alive) setPricesVersion((v) => v + 1);
        } catch {
          break; // sem internet: tenta na próxima vez
        }
      }
      // Pokédex: atualiza se passou 1 dia ou se há carta nova sem preço
      const dexCards = Object.values(data.pokedex ?? {}).flat();
      const dexPrices = loadSetPrices(POKEDEX_PRICES_ID);
      const missing = dexCards.some((c) => !dexPrices?.cards[c.cardId] && !dexPrices?.names[c.cardId]);
      if (alive && dexCards.length && (pricesAreStale(dexPrices) || missing)) {
        setBgPrices('atualizando preços da Pokédex…');
        try {
          saveSetPrices(POKEDEX_PRICES_ID, await fetchCardListPrices(dexCards.map((c) => c.cardId)));
          if (alive) setPricesVersion((v) => v + 1);
        } catch {}
      }
      // Coleções Especiais: mesma regra
      const spIds = (data.specials ?? []).flatMap((c) => c.cards.map((x) => x.cardId));
      if (alive && spIds.length) {
        setBgPrices('atualizando preços das Coleções Especiais…');
        try {
          if (await refreshCardListPrices(SPECIALS_PRICES_ID, spIds)) alive && setPricesVersion((v) => v + 1);
        } catch {}
      }
      if (alive) setBgPrices(null);
    })();
    return () => {
      alive = false;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const sort = normalizeSort(data.homeSort);

  // progresso de cada coleção: todas as variantes (inclusive correções e as adicionadas à mão),
  // com o último filtro de tipo/raridade aplicado naquela coleção — igual à tela da coleção
  const { stats, baskets } = useMemo(() => {
    const m: Record<string, { owned: number; total: number; pct: number; filtered: boolean; tcg: number; cm: number }> = {};
    const baskets: Basket[] = [];
    for (const c of data.collections) {
      const set = loadSet(c.setId);
      if (!set) continue;
      const f = applySavedFilters(setEntries(set, prefsFor(c.setId)), data.filters[c.setId]);
      const owned = (k: string) => isOwned(c.setId, k);
      const v = collectionValue(f.list, owned, loadSetPrices(c.setId));
      m[c.setId] = { ...progress(f.list, owned), filtered: f.active, tcg: v.tcg, cm: v.cm };
      baskets.push({
        setId: c.setId,
        items: f.list.filter((e) => owned(e.key)).map((e) => ({ cardId: e.card.id, variantKey: e.variant.key })),
      });
    }
    return { stats: m, baskets };
  }, [data.collections, data.filters, isOwned, pricesVersion, prefsFor]);

  // Coleções agrupadas por era (ordem fixa das eras); dentro de cada era, a ordenação escolhida.
  const groups = useMemo(() => {
    const date = (s?: string) => s ?? '';
    const pct = (c: CollectionEntry) => stats[c.setId]?.pct ?? 0;
    const cmp = (a: CollectionEntry, b: CollectionEntry) => {
      switch (sort) {
        case 'lancamento_asc':
          return (date(a.releaseDate) || '9999').localeCompare(date(b.releaseDate) || '9999');
        case 'pct_desc':
          return pct(b) - pct(a) || date(b.releaseDate).localeCompare(date(a.releaseDate));
        case 'pct_asc':
          return pct(a) - pct(b) || date(b.releaseDate).localeCompare(date(a.releaseDate));
        default:
          return date(b.releaseDate).localeCompare(date(a.releaseDate));
      }
    };
    const byEra = new Map<string, CollectionEntry[]>();
    for (const c of data.collections) {
      const era = eraPt(c.serieName);
      byEra.set(era, [...(byEra.get(era) ?? []), c]);
    }
    return [...byEra.entries()]
      .sort(([a], [b]) => eraRank(a) - eraRank(b) || a.localeCompare(b))
      .map(([era, list]) => {
        const sorted = [...list].sort(cmp);
        let owned = 0;
        let total = 0;
        for (const c of sorted) {
          owned += stats[c.setId]?.owned ?? 0;
          total += stats[c.setId]?.total ?? 0;
        }
        return { era, list: sorted, owned, total };
      });
  }, [data.collections, sort, stats]);

  // Pokédex: progresso conta cada Pokémon uma vez; valor e evolução somam todas as cartas
  const dexSummary = useMemo(() => {
    const all = data.pokedex ?? {};
    const cards = Object.values(all).flat();
    const prices = loadSetPrices(POKEDEX_PRICES_ID);
    let tcg = 0;
    let cm = 0;
    for (const c of cards) {
      const p = pokedexCardPrice(prices, c.cardId, c.variantKey);
      tcg += p?.tcg ?? 0;
      cm += p?.cm ?? 0;
    }
    return {
      ownedSpecies: Object.values(all).filter((l) => l.length > 0).length,
      totalSpecies: loadSpeciesCache()?.length ?? 1025,
      cardsCount: cards.length,
      tcg,
      cm,
      baskets: [{ setId: POKEDEX_PRICES_ID, items: cards.map((c) => ({ cardId: c.cardId, variantKey: c.variantKey ?? 'normal' })) }] as Basket[],
    };
  }, [data.pokedex, pricesVersion]);

  // Coleções Especiais: valor e evolução de todas as cartas
  const spSummary = useMemo(() => {
    const cards = (data.specials ?? []).flatMap((c) => c.cards);
    return {
      count: cards.length,
      collections: (data.specials ?? []).length,
      ...cardListValue(loadSetPrices(SPECIALS_PRICES_ID), cards),
      baskets: [{ setId: SPECIALS_PRICES_ID, items: cards.map((c) => ({ cardId: c.cardId, variantKey: c.variantKey ?? 'normal' })) }] as Basket[],
    };
  }, [data.specials, pricesVersion]);

  // Resumo geral: soma de todas as coleções, cada uma com o seu último filtro
  const summary = useMemo(() => {
    let owned = 0;
    let total = 0;
    let complete = 0;
    let filteredCount = 0;
    let tcg = 0;
    let cm = 0;
    for (const c of data.collections) {
      const st = stats[c.setId];
      if (!st) continue;
      tcg += st.tcg;
      cm += st.cm;
      owned += st.owned;
      total += st.total;
      if (st.total > 0 && st.owned >= st.total) complete++;
      if (st.filtered) filteredCount++;
    }
    return { owned, total, complete, filteredCount, tcg, cm };
  }, [data.collections, stats]);

  // Linhas da lista: cabeçalho da era + coleções (em pares na visualização em quadros)
  type HomeRow =
    | { kind: 'era'; era: string; count: number; owned: number; total: number; collapsed: boolean }
    | { kind: 'tiles'; key: string; items: CollectionEntry[] }
    | { kind: 'row'; item: CollectionEntry };
  const view = data.homeView ?? 'grade';
  const collapsed = useMemo(() => new Set(data.collapsedEras ?? []), [data.collapsedEras]);
  const rows: HomeRow[] = useMemo(() => {
    const out: HomeRow[] = [];
    for (const g of groups) {
      const isCollapsed = collapsed.has(g.era);
      out.push({ kind: 'era', era: g.era, count: g.list.length, owned: g.owned, total: g.total, collapsed: isCollapsed });
      if (isCollapsed) continue;
      if (view === 'lista') for (const item of g.list) out.push({ kind: 'row', item });
      else
        for (let i = 0; i < g.list.length; i += homeCols)
          out.push({ kind: 'tiles', key: `${g.era}-${i}`, items: g.list.slice(i, i + homeCols) });
    }
    return out;
  }, [groups, collapsed, view, homeCols]);

  // Coleções que chegaram pela nuvem (de outro aparelho) ainda sem as cartas neste aparelho: baixa sozinho
  const [downloading, setDownloading] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  useEffect(() => {
    const missing = data.collections.filter((c) => !loadSet(c.setId));
    if (!missing.length) return;
    let alive = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    (async () => {
      let failed = 0;
      for (let i = 0; i < missing.length && alive; i++) {
        const c = missing[i];
        setDownloading(`baixando cartas de ${c.namePt ?? c.nameEn} (${i + 1}/${missing.length})…`);
        try {
          saveSet(await fetchFullSet(c.setId));
          if (alive) setPricesVersion((v) => v + 1);
        } catch {
          failed++; // falhou esta: segue com as outras e tenta de novo depois
        }
      }
      if (!alive) return;
      setDownloading(null);
      if (failed && retryTick < 5) retry = setTimeout(() => setRetryTick((t) => t + 1), 60000);
    })();
    return () => {
      alive = false;
      if (retry) clearTimeout(retry);
    };
  }, [data.collections.map((c) => c.setId).join('|'), retryTick]); // eslint-disable-line react-hooks/exhaustive-deps

  // Coleções adicionadas antes desta versão não têm o código (ex.: 30C): busca só os dados básicos.
  useEffect(() => {
    const missing = data.collections.filter((c) => !c.code);
    if (!missing.length) return;
    let alive = true;
    (async () => {
      for (const c of missing) {
        try {
          const info = await fetchSetInfo(c.setId);
          if (!alive) return;
          patchCollection(c.setId, {
            code: info.code ?? '',
            serieName: info.serieName ?? c.serieName,
            releaseDate: c.releaseDateManual ? c.releaseDate : info.releaseDate ?? c.releaseDate,
          });
        } catch {
          // sem internet: tenta na próxima vez
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [data.collections.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const [query, setQuery] = useState('');
  const [allSets, setAllSets] = useState<SetSummary[] | null>(() => loadSetsCache());
  const [setsError, setSetsError] = useState<string | null>(null);
  const [busy, setBusy] = useState<{ title: string; done?: number; total?: number } | null>(null);
  const [menu, setMenu] = useState(false);

  const loadSets = useCallback(async () => {
    setSetsError(null);
    try {
      const list = await fetchAllSets();
      setAllSets(list);
      saveSetsCache(list);
    } catch {
      const old = loadSetsCacheAnyAge();
      if (old) setAllSets(old);
      else setSetsError('Sem conexão para buscar as expansões. Toque para tentar de novo.');
    }
  }, []);

  useEffect(() => {
    if (!allSets) loadSets();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const addedIds = useMemo(() => new Set(data.collections.map((c) => c.setId)), [data.collections]);

  const results = useMemo(() => {
    if (!query.trim() || !allSets) return [];
    return allSets.filter((s) => matchesQuery(`${s.namePt ?? ''} ${s.nameEn} ${s.id}`, query)).slice(0, 80);
  }, [query, allSets]);

  const addSet = async (s: SetSummary) => {
    Keyboard.dismiss();
    if (addedIds.has(s.id)) {
      setQuery('');
      openSet(s.id);
      return;
    }
    const title = `Baixando ${s.namePt ?? s.nameEn}…`;
    setBusy({ title });
    try {
      const full = await fetchFullSet(s.id, (done, total) => setBusy({ title, done, total }));
      upsertCollection(full);
      setBusy(null);
      setQuery('');
      openSet(full.id);
    } catch (e) {
      setBusy(null);
      Alert.alert('Não foi possível baixar', 'Verifique a internet e tente de novo.');
    }
  };

  const refreshAllPrices = async () => {
    setMenu(false);
    const list = data.collections.map((c) => loadSet(c.setId)).filter((x): x is NonNullable<typeof x> => !!x);
    try {
      for (let i = 0; i < list.length; i++) {
        const set = list[i];
        const title = `Atualizando preços (${i + 1}/${list.length}) — ${set.namePt ?? set.nameEn}`;
        setBusy({ title });
        const p = await fetchSetPrices(set, (done, total) => setBusy({ title, done, total }));
        saveSetPrices(set.id, p);
      }
      const r = await getRates();
      if (r) setRates(r);
    } catch {
      Alert.alert('Sem conexão', 'Não foi possível atualizar todos os preços agora.');
    } finally {
      setBusy(null);
      setPricesVersion((v) => v + 1);
    }
  };

  const confirmRemove = (c: CollectionEntry) => {
    Alert.alert('Remover coleção', `Remover "${c.namePt ?? c.nameEn}" e todas as marcações dela?`, [
      { text: 'Cancelar', style: 'cancel' },
      { text: 'Remover', style: 'destructive', onPress: () => removeCollection(c.setId) },
    ]);
  };

  const exportBackup = async () => {
    setMenu(false);
    try {
      const uri = writeBackupFile(buildBackup(data));
      if (Platform.OS === 'web') return; // no navegador o arquivo já foi baixado
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(uri, { mimeType: 'application/json', dialogTitle: 'Salvar backup da coleção' });
      } else {
        Alert.alert('Backup criado', uri);
      }
    } catch {
      Alert.alert('Erro', 'Não foi possível gerar o backup.');
    }
  };

  const importBackup = async () => {
    setMenu(false);
    const res = await DocumentPicker.getDocumentAsync({ type: ['application/json', '*/*'], copyToCacheDirectory: true });
    if (res.canceled || !res.assets?.[0]) return;
    try {
      const b = await readBackupFile(res.assets[0].uri);
      Alert.alert(
        'Restaurar backup',
        `Backup de ${b.exportedAt.slice(0, 10)} com ${b.data.collections.length} coleções. Isso substitui tudo o que está no app agora.`,
        [
          { text: 'Cancelar', style: 'cancel' },
          {
            text: 'Restaurar',
            style: 'destructive',
            onPress: () => {
              restoreBackup(b);
              reload();
            },
          },
        ],
      );
    } catch (e: any) {
      Alert.alert('Arquivo inválido', e?.message ?? 'Não consegui ler o backup.');
    }
  };

  const colW = (width - 16 * 2 - 12 * (homeCols - 1)) / homeCols;
  const searching = query.trim().length > 0;

  return (
    <View style={[styles.root, { paddingTop: insets.top + 8 }]}>
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.h1}>Minha Coleção</Text>
          <Text style={styles.h2}>
            {data.collections.length === 0
              ? 'Nenhuma expansão adicionada'
              : `${data.collections.length} ${data.collections.length === 1 ? 'expansão' : 'expansões'}`}
          </Text>
        </View>
        {cloud.configured ? (
          <Pressable onPress={openSettings} style={styles.cloudPill} hitSlop={6}>
            <Text style={[styles.cloudText, cloud.error && !cloud.syncing ? { color: colors.accent } : null]} numberOfLines={1}>
              {!cloud.email ? '☁︎ Conectar' : cloud.syncing ? '☁︎ …' : cloud.error ? '☁︎ !' : '☁︎ ✓'}
            </Text>
          </Pressable>
        ) : null}
        <IconButton label="⋮" onPress={() => setMenu(true)} accessibilityLabel="Menu" />
      </View>

      <View style={styles.searchBox}>
        <GlassShine r={999} />
        <Text style={styles.searchIcon}>⌕</Text>
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Buscar expansão para adicionar…"
          placeholderTextColor={colors.textFaint}
          style={styles.searchInput}
          autoCorrect={false}
          returnKeyType="search"
        />
        {query ? (
          <Pressable onPress={() => setQuery('')} hitSlop={10}>
            <Text style={styles.clear}>✕</Text>
          </Pressable>
        ) : null}
      </View>

      {!searching && data.collections.length > 0 ? (
        <View style={styles.toolbar}>
          <Pressable style={styles.sortBtn} onPress={() => setSortPicker(true)} hitSlop={6}>
            <GlassShine r={999} />
            <Text style={styles.sortLabel}>Ordenar</Text>
            <Text style={styles.sortValue} numberOfLines={1}>
              {sortLabel(sort)} ▾
            </Text>
          </Pressable>
          <View style={styles.viewToggle}>
            {(['grade', 'lista'] as const).map((v) => (
              <Pressable
                key={v}
                onPress={() => setHomeView(v)}
                style={[styles.viewBtn, view === v && styles.viewBtnOn]}
                accessibilityLabel={v === 'grade' ? 'Ver em quadros' : 'Ver em lista'}
              >
                <Text style={[styles.viewBtnText, view === v && { color: colors.text }]}>{v === 'grade' ? '▦' : '☰'}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}

      {searching ? (
        <FlatList
          key="resultados"
          data={results}
          keyExtractor={(s) => s.id}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: insets.bottom + TAB_BAR_SPACE }}
          ListEmptyComponent={
            <Pressable onPress={setsError ? loadSets : undefined}>
              <Text style={styles.empty}>
                {setsError ?? (allSets ? 'Nenhuma expansão encontrada com esse nome.' : 'Carregando lista de expansões…')}
              </Text>
            </Pressable>
          }
          renderItem={({ item }) => (
            <Pressable style={({ pressed }) => [styles.result, pressed && { backgroundColor: colors.surface2 }]} onPress={() => addSet(item)}>
              <SetLogo setId={item.id} logo={item.logo} symbol={item.symbol} style={styles.resultLogo} />
              <View style={{ flex: 1 }}>
                <Text style={styles.resultName} numberOfLines={2}>
                  {item.namePt ?? item.nameEn}
                </Text>
                <Text style={styles.resultSub} numberOfLines={1}>
                  {[item.namePt && item.namePt !== item.nameEn ? item.nameEn : null, `${item.total} cartas`].filter(Boolean).join('  ·  ')}
                </Text>
              </View>
              <Text style={[styles.addTag, addedIds.has(item.id) && styles.addedTag]}>{addedIds.has(item.id) ? 'Abrir' : '+ Adicionar'}</Text>
            </Pressable>
          )}
        />
      ) : (
        <FlatList
          key="colecoes"
          data={rows}
          keyExtractor={(r) => (r.kind === 'era' ? `era-${r.era}` : r.kind === 'tiles' ? r.key : r.item.setId)}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: insets.bottom + TAB_BAR_SPACE, gap: view === 'lista' ? 8 : 12 }}
          ListHeaderComponent={
            <View>
            {data.collections.length > 0 ? (
              <SummaryCard
                owned={summary.owned}
                total={summary.total}
                collections={data.collections.length}
                complete={summary.complete}
                filteredCount={summary.filteredCount}
                extraRows={[
                  {
                    label: 'Valor da coleção (TCGplayer)',
                    value: rates ? fmtMoney(summary.tcg * rates.usd, 'R$') : fmtMoney(summary.tcg, 'US$'),
                    hint: `${fmtMoney(summary.tcg, 'US$')} · preço de mercado nos EUA`,
                  },
                  {
                    label: 'Valor da coleção (Cardmarket)',
                    value: rates ? fmtMoney(summary.cm * rates.eur, 'R$') : fmtMoney(summary.cm, '€'),
                    hint: `${fmtMoney(summary.cm, '€')} · preço de mercado na Europa`,
                  },
                ]}
              >
                <EvolutionPanel baskets={baskets} rates={rates} version={pricesVersion} />
                {downloading || bgPrices ? <Text style={styles.bgPrices}>{downloading ?? bgPrices}</Text> : null}
              </SummaryCard>
            ) : null}
            {dexSummary.cardsCount > 0 ? (
              <PokedexSummary
                ownedSpecies={dexSummary.ownedSpecies}
                totalSpecies={dexSummary.totalSpecies}
                cardsCount={dexSummary.cardsCount}
                tcg={dexSummary.tcg}
                cm={dexSummary.cm}
                rates={rates}
                baskets={dexSummary.baskets}
                version={pricesVersion}
              />
            ) : null}
            {spSummary.count > 0 ? (
              <ValueSummary
                kicker="COLEÇÕES ESPECIAIS"
                countLabel={`Cartas em ${spSummary.collections} ${spSummary.collections === 1 ? 'coleção' : 'coleções'}`}
                count={spSummary.count}
                tcg={spSummary.tcg}
                cm={spSummary.cm}
                rates={rates}
                baskets={spSummary.baskets}
                version={pricesVersion}
                hint="todas as coleções especiais"
              />
            ) : null}
            </View>
          }
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Text style={styles.emptyTitle}>Comece sua coleção</Text>
              <Text style={styles.empty}>Digite o nome de uma expansão no campo acima, por exemplo “Evoluções Prismáticas” ou “Fagulhas Impetuosas”.</Text>
            </View>
          }
          renderItem={({ item: r }) => {
            if (r.kind === 'era') {
              const pct = r.total ? (r.owned / r.total) * 100 : 0;
              return (
                <Pressable style={styles.eraHeader} onPress={() => toggleEra(r.era)} hitSlop={4}>
                  <Text style={styles.eraArrow}>{r.collapsed ? '▸' : '▾'}</Text>
                  <Text style={styles.eraName} numberOfLines={1}>
                    {r.era.toUpperCase()}
                  </Text>
                  <Text style={styles.eraCount}>{`${r.count} ${r.count === 1 ? 'coleção' : 'coleções'} · ${formatPct(pct)}`}</Text>
                </Pressable>
              );
            }
            if (r.kind === 'row') {
              const st = stats[r.item.setId] ?? { owned: 0, total: 0, pct: 0, filtered: false };
              return <CollectionRow item={r.item} st={st} onPress={() => openSet(r.item.setId)} onLongPress={() => confirmRemove(r.item)} />;
            }
            return (
              <View style={{ flexDirection: 'row', gap: 12 }}>
                {r.items.map((item) => (
                  <CollectionTile
                    key={item.setId}
                    item={item}
                    width={colW}
                    st={stats[item.setId] ?? { owned: 0, total: 0, pct: 0, filtered: false }}
                    onPress={() => openSet(item.setId)}
                    onLongPress={() => confirmRemove(item)}
                  />
                ))}
              </View>
            );
          }}
        />
      )}

      <Modal visible={sortPicker} transparent animationType="fade" onRequestClose={() => setSortPicker(false)}>
        <Pressable style={styles.sortBackdrop} onPress={() => setSortPicker(false)}>
          <View style={styles.sortBox}>
            <Text style={styles.sortTitle}>Ordenar coleções por</Text>
            {HOME_SORTS.map((o) => (
              <Pressable
                key={o.value}
                style={styles.sortItem}
                onPress={() => {
                  setHomeSort(o.value);
                  setSortPicker(false);
                }}
              >
                <Text style={[styles.sortItemText, o.value === sort && { color: colors.accent, fontWeight: '800' }]}>{o.label}</Text>
                {o.value === sort ? <Text style={{ color: colors.accent, fontWeight: '900' }}>✓</Text> : null}
              </Pressable>
            ))}
          </View>
        </Pressable>
      </Modal>

      <Modal visible={menu} transparent animationType="fade" onRequestClose={() => setMenu(false)}>
        <Pressable style={styles.menuBackdrop} onPress={() => setMenu(false)}>
          <View style={[styles.menu, { top: insets.top + 56 }]}>
            <Pressable
              style={styles.menuItem}
              onPress={() => {
                setMenu(false);
                openSettings();
              }}
            >
              <Text style={styles.menuText}>⚙︎  Configurações</Text>
              <Text style={styles.menuSub}>País padrão das cartas e outras opções</Text>
            </Pressable>
            <Pressable style={styles.menuItem} onPress={exportBackup}>
              <Text style={styles.menuText}>Exportar backup</Text>
              <Text style={styles.menuSub}>Salvar no Drive, WhatsApp, e-mail…</Text>
            </Pressable>
            <Pressable style={styles.menuItem} onPress={importBackup}>
              <Text style={styles.menuText}>Importar backup</Text>
              <Text style={styles.menuSub}>Restaurar a partir de um arquivo</Text>
            </Pressable>
            <Pressable style={styles.menuItem} onPress={refreshAllPrices}>
              <Text style={styles.menuText}>Atualizar preços de todas as coleções</Text>
              <Text style={styles.menuSub}>TCGplayer e Cardmarket (atualizam sozinhos 1x por dia ao abrir a coleção)</Text>
            </Pressable>
            <Pressable
              style={styles.menuItem}
              onPress={() => {
                setMenu(false);
                setAllSets(null);
                loadSets();
              }}
            >
              <Text style={styles.menuText}>Atualizar lista de expansões</Text>
              <Text style={styles.menuSub}>Busca lançamentos novos</Text>
            </Pressable>
            <View style={styles.menuItem}>
              <Text style={styles.menuSub}>Dica: segure o dedo sobre uma coleção para removê-la. Dados das cartas: TCGdex.</Text>
              <Text style={[styles.menuSub, { marginTop: 8 }]}>{`App ${versionLabel()}`}</Text>
            </View>
          </View>
        </Pressable>
      </Modal>

      <BusyModal visible={!!busy} title={busy?.title ?? ''} done={busy?.done} total={busy?.total} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: 'transparent' },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, marginBottom: 12 },
  h1: { color: colors.text, fontSize: 34, fontWeight: '900', letterSpacing: -0.5 },
  h2: { color: colors.textDim, marginTop: 2 },
  cloudPill: {
    marginRight: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  cloudText: { color: colors.text, fontWeight: '800', fontSize: 13 },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 16,
    marginBottom: 14,
    paddingHorizontal: 16,
    backgroundColor: colors.surface,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  searchIcon: { color: colors.textDim, fontSize: 20, marginRight: 6 },
  searchInput: { flex: 1, color: colors.text, fontSize: 16, paddingVertical: 12 },
  clear: { color: colors.textDim, fontSize: 16, paddingLeft: 8 },
  result: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, paddingHorizontal: 10, borderRadius: 16, gap: 12 },
  resultLogo: { width: 72, height: 36 },
  resultName: { color: colors.text, fontWeight: '700', fontSize: 15 },
  resultSub: { color: colors.textDim, fontSize: 12, marginTop: 2 },
  addTag: { color: colors.accent, fontWeight: '700', fontSize: 13 },
  addedTag: { color: colors.success },
  bgPrices: { color: colors.textFaint, fontSize: 11, marginTop: 8 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 16, marginTop: -4, marginBottom: 10 },
  sortBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.surface,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    paddingHorizontal: 14,
    paddingVertical: 10,
    overflow: 'hidden',
  },
  sortLabel: { color: colors.textFaint, fontSize: 12 },
  sortValue: { color: colors.text, fontSize: 13, fontWeight: '700', flexShrink: 1 },
  viewToggle: { flexDirection: 'row', backgroundColor: colors.surface, borderRadius: 999, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, padding: 3 },
  viewBtn: { width: 40, height: 34, alignItems: 'center', justifyContent: 'center', borderRadius: 999 },
  viewBtnOn: { backgroundColor: colors.surface2 },
  viewBtnText: { color: colors.textFaint, fontSize: 18 },
  eraHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 8,
    paddingHorizontal: 4,
    marginTop: 4,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  eraArrow: { color: colors.gold, fontSize: 16, width: 16 },
  eraName: { color: colors.gold, fontSize: 14, fontWeight: '900', letterSpacing: 0.8, flex: 1 },
  eraCount: { color: colors.textDim, fontSize: 12 },
  sortBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', padding: 28 },
  sortBox: { backgroundColor: colors.sheet, borderRadius: 24, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, paddingVertical: 12 },
  sortTitle: { color: colors.text, fontSize: 16, fontWeight: '800', paddingHorizontal: 18, marginBottom: 6 },
  sortItem: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 18, paddingVertical: 12 },
  sortItemText: { color: colors.text, fontSize: 15 },
  emptyBox: { paddingTop: 40, alignItems: 'center', paddingHorizontal: 20 },
  emptyTitle: { color: colors.text, fontSize: 18, fontWeight: '700', marginBottom: 6 },
  empty: { color: colors.textDim, textAlign: 'center', lineHeight: 20, marginTop: 16 },
  menuBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)' },
  menu: { position: 'absolute', right: 16, width: 270, backgroundColor: colors.sheet, borderRadius: 20, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, paddingVertical: 4 },
  menuItem: { paddingHorizontal: 16, paddingVertical: 12 },
  menuText: { color: colors.text, fontWeight: '700' },
  menuSub: { color: colors.textDim, fontSize: 12, marginTop: 2 },
});
