/** Cartas da Pokédex de antes do campo de país: ficam todas no Brasil (as que já têm país não mudam). */
export function withPokedexCountry<T extends { country?: string }>(p: Record<string, T[]>): Record<string, T[]> {
  if (!Object.values(p).some((l) => l?.some((c) => !c.country))) return p;
  const out: Record<string, T[]> = {};
  for (const [k, l] of Object.entries(p)) out[k] = (l ?? []).map((c) => (c.country ? c : { ...c, country: 'BR' }));
  return out;
}
