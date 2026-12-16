export type ProxyScanInput = { name: string; quantity: number };

export type ProxyScanReportItem = { card?: { name: string }; totalProxies?: number; totalOwned?: number };

export type ProxyScanResult = ProxyScanInput & {
  proxyQuantity: number;
  ownedQuantity: number;
};

export function normalizeCardName(value: string | undefined | null) {
  return String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

export function parseCardList(text: string): ProxyScanInput[] {
  const cards = new Map<string, ProxyScanInput>();

  for (const rawLine of text.replace(/\r/g, "").split("\n")) {
    const line = rawLine.replace(/^\s*(?:[-*]|\d+[.)])\s*/, "").replace(/\s+#.*$/, "").trim();
    if (!line || /^(?:main|sideboard|commander|companion|maybeboard|name|deck)\s*:?$/i.test(line)) continue;

    const match = line.match(/^(\d+)\s*[xX]?\s+(.+?)\s*$/);
    const quantity = match ? Number(match[1]) : 1;
    const name = (match ? match[2] : line).trim();
    if (!name || !Number.isFinite(quantity) || quantity < 1) continue;

    const key = normalizeCardName(name);
    const existing = cards.get(key);
    cards.set(key, { name: existing?.name ?? name, quantity: (existing?.quantity ?? 0) + quantity });
  }

  return Array.from(cards.values()).sort((a, b) => a.name.localeCompare(b.name));
}

export function matchCardListToProxyReport(cards: ProxyScanInput[], proxyReport: ProxyScanReportItem[]): ProxyScanResult[] {
  const byName = new Map(proxyReport.map(item => [normalizeCardName(item.card?.name), item]));

  return cards.flatMap(card => {
    const match = byName.get(normalizeCardName(card.name));
    const proxyQuantity = match?.totalProxies ?? 0;
    const ownedQuantity = match?.totalOwned ?? 0;
    return proxyQuantity > 0 ? [{ ...card, proxyQuantity, ownedQuantity }] : [];
  });
}
