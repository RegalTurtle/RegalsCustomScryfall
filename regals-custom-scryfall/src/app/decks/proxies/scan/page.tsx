"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { matchCardListToProxyReport, parseCardList, type ProxyScanResult } from "@/utils/proxyScan";

type ProxyReportItem = { card?: { name: string }; totalProxies?: number; totalOwned?: number };

export default function ProxyScanPage() {
  const [proxyReport, setProxyReport] = useState<ProxyReportItem[]>([]);
  const [listText, setListText] = useState("");
  const [moxfieldUrl, setMoxfieldUrl] = useState("");
  const [results, setResults] = useState<ProxyScanResult[]>([]);
  const [sourceName, setSourceName] = useState("");
  const [scanComplete, setScanComplete] = useState(false);
  const [reportLoaded, setReportLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/decks/proxy_report")
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? "Could not load proxy report");
        setProxyReport(data.proxyReport ?? []);
        setReportLoaded(true);
      })
      .catch(err => setError(err instanceof Error ? err.message : "Could not load proxy report"))
      .finally(() => setLoading(false));
  }, []);

  const showResults = (cards: ReturnType<typeof parseCardList>, name = "") => {
    setResults(matchCardListToProxyReport(cards, proxyReport));
    setSourceName(name);
    setScanComplete(cards.length > 0);
    if (cards.length === 0) setError("No cards were found. Use one card per line, optionally prefixed with a quantity.");
  };

  const scanList = () => {
    setError("");
    showResults(parseCardList(listText));
  };

  const importMoxfield = async () => {
    setScanning(true);
    setError("");
    try {
      const response = await fetch("/api/decks/proxy_scan/moxfield", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: moxfieldUrl }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Could not import Moxfield deck");
      setListText(data.cards.map((card: { name: string; quantity: number }) => `${card.quantity} ${card.name}`).join("\n"));
      showResults(data.cards, data.deckName);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not import Moxfield deck");
    } finally {
      setScanning(false);
    }
  };


  return (
    <div className="min-h-screen bg-teal-900 p-6 text-white">
      <div className="mx-auto max-w-6xl">
        <div className="mb-6 flex items-center justify-between gap-3">
          <div><p className="text-sm uppercase tracking-wide text-teal-100/75">Proxy report</p><h1 className="text-3xl font-bold">Scan a card list</h1></div>
          <Link href="/decks/proxies" className="rounded bg-teal-100 px-4 py-2 font-medium text-teal-900 hover:bg-white">Back to proxy report</Link>
        </div>

        <div className="grid gap-5 lg:grid-cols-[1fr_1fr]">
          <section className="rounded-lg border border-teal-700 bg-slate-900/50 p-5 shadow-lg">
            <h2 className="mb-2 text-lg font-semibold">Paste a list</h2>
            <p className="mb-3 text-sm text-teal-100/75">Find cards on this list that you currently proxy, so you can decide what to buy. Enter one card per line, optionally with a quantity.</p>
            <textarea value={listText} onChange={event => setListText(event.target.value)} rows={12} placeholder={'4 Lightning Bolt\n2 Counterspell\n1 Sol Ring'} className="w-full rounded border border-teal-600 bg-slate-800 px-3 py-2 text-sm text-white outline-none focus:ring-2 focus:ring-teal-400" />
            <button type="button" onClick={scanList} disabled={!reportLoaded || scanning} className="mt-3 rounded bg-teal-600 px-4 py-2 font-semibold hover:bg-teal-500 disabled:bg-slate-600">Scan list</button>
          </section>
          <section className="rounded-lg border border-teal-700 bg-slate-900/50 p-5 shadow-lg">
            <h2 className="mb-2 text-lg font-semibold">Import from Moxfield</h2>
            <p className="mb-3 text-sm text-teal-100/75">Paste a public deck URL and we'll import its card quantities.</p>
            <input value={moxfieldUrl} onChange={event => setMoxfieldUrl(event.target.value)} placeholder="https://www.moxfield.com/decks/..." className="w-full rounded border border-teal-600 bg-slate-800 px-3 py-2 text-sm text-white outline-none focus:ring-2 focus:ring-teal-400" />
            <button type="button" onClick={importMoxfield} disabled={!moxfieldUrl.trim() || scanning || !reportLoaded} className="mt-3 rounded bg-indigo-600 px-4 py-2 font-semibold hover:bg-indigo-500 disabled:bg-slate-600">{scanning ? "Importing..." : "Import and scan"}</button>
          </section>
        </div>

        {error && <p className="mt-5 rounded border border-red-400 bg-red-900/40 px-3 py-2 text-sm text-red-100">{error}</p>}
        {loading && <p className="mt-5 text-sm text-teal-100/75">Loading your proxy report...</p>}
        {scanComplete && !error && results.length === 0 && <p role="status" className="mt-6 text-teal-100">None of the cards on this list appear in your proxy report.</p>}
        {results.length > 0 && <div className="mt-6"><p className="mb-3 text-sm text-teal-100/80">{sourceName ? `${sourceName} | ` : ""}{results.length} cards from your list found in your proxy report</p>
          <div className="overflow-x-auto rounded-lg border border-teal-700"><table className="w-full text-left text-sm"><thead className="bg-slate-900 text-teal-100"><tr><th className="px-4 py-3">Card</th><th className="px-4 py-3">Proxied across decks</th><th className="px-4 py-3">Owned copies</th></tr></thead><tbody>{results.map(result => <tr key={result.name} className="border-t border-teal-800 bg-slate-900/60"><td className="px-4 py-3 font-semibold">{result.name}</td><td className="px-4 py-3">{result.proxyQuantity}</td><td className="px-4 py-3">{result.ownedQuantity}</td></tr>)}</tbody></table></div>
        </div>}
      </div>
    </div>
  );
}
