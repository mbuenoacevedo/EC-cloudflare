// Versión mínima del agregador para el esqueleto Cloudflare.
// El puerto definitivo debe copiar la lógica completa de EC/src/aggregator.js
// (variantes, modificadores, pets y binding) antes de darlo por terminado.

function emptyEntry() {
  return { min: 0, median: 0, max: 0, quantity: 0, count: 0 };
}

function addAuction(items, auction, source) {
  const id = Number(auction?.item?.id);
  if (!Number.isFinite(id) || id <= 0) return;
  const unitPrice = Number(auction?.unit_price ?? auction?.buyout ?? 0);
  const quantity = Number(auction?.quantity || 1);
  const entry = items.get(id) || emptyEntry();
  const total = unitPrice * quantity;
  entry.min = entry.min ? Math.min(entry.min, unitPrice) : unitPrice;
  entry.max = Math.max(entry.max, unitPrice);
  entry.quantity += quantity;
  entry.count += 1;
  entry.median = entry.median ? Math.round((entry.median + unitPrice) / 2) : unitPrice;
  entry.source = source;
  items.set(id, entry);
}

export function aggregateAuctions({ auctions = [], commodities = [], snapshot = Date.now() } = {}) {
  const items = new Map();
  for (const auction of auctions) addAuction(items, auction, 'realm');
  for (const auction of commodities) addAuction(items, auction, 'commodity');
  return {
    snapshot,
    fetchedAt: Date.now(),
    totals: {
      auctions: auctions.length,
      commodities: commodities.length,
      items: items.size,
    },
    items,
  };
}

export function snapshotToJson(snapshot) {
  return {
    snapshot: snapshot.snapshot,
    fetchedAt: snapshot.fetchedAt,
    totals: snapshot.totals,
    items: [...snapshot.items].map(([id, entry]) => [id, entry.min, entry.median,
      entry.max, entry.quantity, entry.count, entry.source || '']),
  };
}
