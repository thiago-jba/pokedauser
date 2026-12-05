// Teste temporário: grupos e cartas do Trick or Trade no TCGplayer (tcgcsv.com)
const UA = { headers: { 'user-agent': 'PokeColecao/1.0 (app pessoal de colecao)' } };
const get = async (u) => (await fetch(u, UA)).json();
const groups = (await get('https://tcgcsv.com/tcgplayer/3/groups')).results;
const tot = groups.filter((g) => /trick or trade/i.test(g.name));
console.log(`::notice title=Grupos TOT::${tot.map((g) => `${g.groupId} | ${g.name} | ${g.abbreviation} | ${g.publishedOn}`).join(' ;; ')}`);
for (const g of tot) {
  const prods = (await get(`https://tcgcsv.com/tcgplayer/3/${g.groupId}/products`)).results;
  const sample = prods.slice(0, 6).map((p) => `${p.productId} ${p.name} [${(p.extendedData ?? []).map((e) => `${e.name}=${String(e.value).slice(0, 40)}`).join(', ')}] ${p.imageUrl}`);
  console.log(`::notice title=${g.name} (${prods.length} produtos)::${sample.join(' ;; ').replace(/%/g, '%25').slice(0, 3500)}`);
}
