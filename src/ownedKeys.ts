// Marcações ("tenho") feitas com dados antigos da fonte de cartas continuam valendo.
//
// A chave de uma marcação é "idDaCarta#tipo|subtipo|tamanho|acabamento|carimbos". Quando a fonte de cartas
// (TCGdex) muda os dados de uma expansão já lançada, a chave da mesma carta física pode mudar:
//  - passa a trazer um carimbo que a coleção inteira tem (ex.: "30th-anniversary" em todas as cartas
//    da Celebração de 30 Anos): "normal" vira "normal||||30th-anniversary";
//  - a versão base passa de Normal para Holo (ou o contrário), ex.: Coleção Clássica de 30 Anos.
// Aparelhos com dados de épocas diferentes gravam chaves diferentes para a mesma carta. Aqui a chave
// procurada é comparada "sem esses detalhes", sem regravar nada (cada aparelho continua com a sua).

export const splitOwnedKey = (full: string) => {
  const i = full.indexOf('#');
  return { cardId: full.slice(0, i), parts: full.slice(i + 1).split('|') };
};

/** Chave sem os carimbos que a coleção inteira tem. */
export function canonicalOwnedKey(full: string, ignored: ReadonlySet<string>): string {
  const { cardId, parts } = splitOwnedKey(full);
  while (parts.length < 5) parts.push('');
  parts[4] = parts[4]
    .split('+')
    .filter((s) => s && !ignored.has(s))
    .join('+');
  return `${cardId}#${parts.join('|').replace(/\|+$/, '')}`;
}

export interface OwnedResolver {
  /** chave guardada que vale para a chave procurada (ou undefined se não tem) */
  resolve: (key: string) => string | undefined;
}

/**
 * @param owned marcações da expansão (chave -> país)
 * @param ignored carimbos que a coleção inteira tem
 * @param baseKeyOf chave da versão base de uma carta (a que conta como "Normal")
 * @param variantsOf chaves (já sem carimbos da coleção) de todas as versões conhecidas de uma carta
 */
export function makeOwnedResolver(
  owned: Record<string, string> | undefined,
  ignored: ReadonlySet<string>,
  baseKeyOf: (cardId: string) => string | undefined,
  variantsOf: (cardId: string) => ReadonlySet<string>,
): OwnedResolver {
  const keys = Object.keys(owned ?? {});
  let canon: Map<string, string> | null = null;
  const canonMap = () => {
    if (!canon) {
      canon = new Map();
      for (const k of keys) {
        const c = canonicalOwnedKey(k, ignored);
        if (!canon.has(c)) canon.set(c, k);
      }
    }
    return canon;
  };
  return {
    resolve(key) {
      if (!owned) return undefined;
      if (owned[key] !== undefined) return key;
      if (!keys.length) return undefined;
      const c = canonicalOwnedKey(key, ignored);
      const hit = canonMap().get(c);
      if (hit) return hit;
      // versão base que mudou de Normal para Holo (ou o contrário) na fonte de dados
      const { cardId, parts } = splitOwnedKey(c);
      if (parts.length !== 1 || (parts[0] !== 'normal' && parts[0] !== 'holo')) return undefined;
      const other = `${cardId}#${parts[0] === 'normal' ? 'holo' : 'normal'}`;
      const otherHit = canonMap().get(other);
      if (!otherHit) return undefined;
      const base = baseKeyOf(cardId);
      if (!base || canonicalOwnedKey(base, ignored) !== c) return undefined;
      if (variantsOf(cardId).has(other)) return undefined; // a outra versão existe de verdade: são cartas diferentes
      return otherHit;
    },
  };
}
