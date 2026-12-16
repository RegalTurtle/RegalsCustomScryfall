"use client"

import type deckData from "@/data/decks";
import { deckFormatLabel } from "@/utils/edhBracket";
import authorization from "@/authorization";
import CardAddSystem from "@/components/CardAddSystem";
import CardEditModal from "@/components/CardEditModal";
import CardPiles from "@/components/CardPiles";
import { useCardPerformanceMarkers } from "@/components/useCardPerformanceMarkers";
import DeckBulkEditModal from "@/components/DeckBulkEditModal";
import DeckExportModal from "@/components/DeckExportModal";
import GameFormModal from "@/components/GameFormModal";
import RegalsMagicHeader from "@/components/RegalsMagicHeader"
import { Card, CardPile, CollectionTypeOption, Deck, GameStats, SerializedGame } from "@/types";
import { useSession } from "next-auth/react";
import { useParams } from 'next/navigation';
import { DragEvent, useEffect, useMemo, useState } from "react";
import { fetchScryfallJson } from "@/utils/scryfallRateLimit";
import { CardGroupMode, CardSortMode, groupCardsByManaValue, groupCardsByTags, groupCardsByType } from "@/utils/deckGrouping";

type ScryfallCard = {
  name: string;
  set: string;
  collector_number: string;
  finishes: string[];
  image_uris?: { normal: string };
  card_faces?: Array<{
    image_uris?: { normal: string };
    oracle_text?: string;
    colors?: string[];
  }>;
  oracle_text?: string;
  colors?: string[];
  color_identity: string[];
  type_line: string;
  cmc: number;
  game_changer?: boolean;
  object?: string;
};

type DroppedCardLookup = {
  name?: string;
  set?: string;
  cn?: string;
  scryfallId?: string;
  moxfieldAssetUrl?: string;
};

type DeckSection = "cards" | "sideboard" | "maybeboard" | "wishlist";

type GameBreakdownColumn = {
  key: string;
  label: string;
  games: DisplayGame[];
  expectedWinRate: number | null;
};

type ManaCurveBucket = {
  manaValue: number;
  permanents: number;
  spells: number;
  total: number;
  cards: Card[];
};

type ManaCurveGroup = {
  label: string;
  cards: Card[];
  total: number;
};

const ignoredDragNames = new Set(["front", "back", "card", "image"]);

const WUBRG = ["W", "U", "B", "R", "G"];
const resultLabels = {
  win: "Win",
  loss: "Loss",
  tie: "Tie",
};

function countCards(cards: Card[]): number {
  return cards.reduce((sum, card) => sum + card.quant, 0);
}

function isLand(card: Card): boolean {
  return (card.type ?? "").toLowerCase().includes("land");
}

function isSpell(card: Card): boolean {
  const type = (card.type ?? "").toLowerCase();
  return type.includes("instant") || type.includes("sorcery");
}

function getManaValue(card: Card): number {
  return Math.max(0, Math.floor(card.cmc));
}

function getManaCurve(cards: Card[]): ManaCurveBucket[] {
  const nonLandCards = cards.filter(card => !isLand(card));
  const maxManaValue = Math.max(0, ...nonLandCards.map(getManaValue));

  return Array.from({ length: maxManaValue + 1 }, (_, manaValue) => {
    const cardsAtManaValue = nonLandCards
      .filter(card => getManaValue(card) === manaValue)
      .sort((a, b) => a.name.localeCompare(b.name));
    const spells = cardsAtManaValue
      .filter(isSpell)
      .reduce((sum, card) => sum + card.quant, 0);
    const permanents = cardsAtManaValue
      .filter(card => !isSpell(card))
      .reduce((sum, card) => sum + card.quant, 0);

    return {
      manaValue,
      permanents,
      spells,
      total: permanents + spells,
      cards: cardsAtManaValue,
    };
  });
}

function getCardTypeGroup(card: Card): string {
  const type = (card.type ?? "").toLowerCase();
  if (type.includes("instant")) return "Instants";
  if (type.includes("sorcery")) return "Sorceries";
  if (type.includes("creature")) return "Creatures";
  if (type.includes("artifact")) return "Artifacts";
  if (type.includes("enchantment")) return "Enchantments";
  if (type.includes("planeswalker")) return "Planeswalkers";
  if (type.includes("battle")) return "Battles";
  return "Other";
}

function groupManaCurveCards(cards: Card[]): ManaCurveGroup[] {
  const groups = cards.reduce<Record<string, Card[]>>((acc, card) => {
    const label = getCardTypeGroup(card);
    acc[label] = [...(acc[label] ?? []), card];
    return acc;
  }, {});

  const order = ["Creatures", "Artifacts", "Enchantments", "Planeswalkers", "Battles", "Instants", "Sorceries", "Other"];
  return Object.entries(groups)
    .map(([label, groupCards]) => ({
      label,
      cards: groupCards.sort((a, b) => a.name.localeCompare(b.name)),
      total: countCards(groupCards),
    }))
    .sort((a, b) => order.indexOf(a.label) - order.indexOf(b.label));
}

function formatPercent(value: number | null): string {
  return value === null ? "N/A" : `${value.toFixed(2)}%`;
}

function getWinPercent(games: DisplayGame[]): number | null {
  if (games.length === 0) return null;
  const wins = games.filter(game => game.result === "win").length;
  return (wins / games.length) * 100;
}

function findCardImage(cards: Card[], cardName: string | null): string | null {
  if (!cardName) return null;
  return cards.find(card => card.name === cardName)?.image ?? null;
}

function findCard(cards: Card[], cardName: string | null): Card | undefined {
  if (!cardName) return undefined;
  return cards.find(card => card.name === cardName);
}

function findPlannedSwapSourceSection(deck: DeckDetailsData, cardName: string): Exclude<DeckSection, "cards"> {
  if (deck.maybeboard.some(card => card.name === cardName)) return "maybeboard";
  if (deck.wishlist.some(card => card.name === cardName)) return "wishlist";
  if (deck.sideboard.some(card => card.name === cardName)) return "sideboard";
  return "maybeboard";
}

const plannedSwapTargetLabels: Record<Exclude<DeckSection, "cards">, string> = {
  sideboard: "Sideboard",
  maybeboard: "Physical Maybeboard",
  wishlist: "Online Maybeboard",
};

function getCardImage(card: ScryfallCard): string {
  return card.image_uris?.normal ?? card.card_faces?.[0]?.image_uris?.normal ?? "";
}

function getCardOracle(card: ScryfallCard): string {
  return card.oracle_text ?? card.card_faces?.map(face => face.oracle_text ?? "").join(" // ") ?? "";
}

function getCardColors(card: ScryfallCard): string {
  if (card.colors) {
    return WUBRG.filter(c => card.colors?.includes(c)).join("");
  }

  if (card.card_faces && card.card_faces.length > 0) {
    return card.card_faces
      .map(face => WUBRG.filter(c => face.colors?.includes(c)).join(""))
      .join(" // ");
  }

  return "";
}

function getDroppedCardLookup(event: DragEvent): DroppedCardLookup {
  const getUsefulName = (value: string | null | undefined) => {
    const trimmed = value?.trim();
    if (!trimmed || ignoredDragNames.has(trimmed.toLowerCase())) return undefined;
    return trimmed;
  };
  const parseSource = (source: string): DroppedCardLookup | null => {
    const decodedSource = decodeURIComponent(source);
    const scryfallId = decodedSource.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0];
    if (scryfallId) return { scryfallId };
    if (/assets\.moxfield\.net\/cards\/card-[^/?#]+/i.test(decodedSource)) {
      return { moxfieldAssetUrl: decodedSource };
    }

    const setCnPatterns = [
      /[?&#](?:set|s)=([A-Z0-9]{2,6}).*?[?&#](?:cn|collector(?:_number)?|number)=([A-Z0-9]+[-\w]*[a-z]?)/i,
      /(?:\(|\b)([A-Z0-9]{2,6})\)\s+([A-Z0-9]+[-\w]*[a-z]?)(?=\s|$|[/?&#)])/i,
    ];

    for (const pattern of setCnPatterns) {
      const setCnMatch = decodedSource.match(pattern);
      if (setCnMatch) {
        return {
          set: setCnMatch[1].toLowerCase(),
          cn: setCnMatch[2],
        };
      }
    }

    return null;
  };

  const html = event.dataTransfer.getData("text/html");
  if (html) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const attributeValues = Array.from(doc.querySelectorAll("*"))
      .flatMap(element => Array.from(element.attributes).map(attribute => attribute.value))
      .filter((value): value is string => Boolean(value));

    let moxfieldAssetLookup: DroppedCardLookup | null = null;
    for (const attributeValue of attributeValues) {
      const parsed = parseSource(attributeValue);
      if (parsed?.moxfieldAssetUrl) {
        moxfieldAssetLookup = parsed;
        continue;
      }
      if (parsed) return parsed;
    }

    const image = doc.querySelector("img");
    const name = getUsefulName(image?.getAttribute("data-card-name"))
      ?? getUsefulName(image?.getAttribute("data-name"))
      ?? getUsefulName(image?.getAttribute("alt"))
      ?? getUsefulName(image?.getAttribute("title"))
      ?? getUsefulName(image?.getAttribute("aria-label"))
      ?? getUsefulName(doc.body.textContent);

    if (name) return { name };
    if (moxfieldAssetLookup) return moxfieldAssetLookup;
  }

  const plainText = event.dataTransfer.getData("text/plain").trim();
  if (plainText) {
    const parsed = parseSource(plainText);
    if (parsed) return parsed;
    const name = getUsefulName(plainText);
    if (name && !name.startsWith("http")) return { name };
  }

  return {};
}

function describeDroppedLookup(lookup: DroppedCardLookup): string {
  if (lookup.scryfallId) return `Scryfall ID ${lookup.scryfallId}`;
  if (lookup.set && lookup.cn) return `${lookup.set.toUpperCase()} ${lookup.cn}`;
  if (lookup.moxfieldAssetUrl) return "a Moxfield image URL without card identity";
  if (lookup.name) return lookup.name;
  return "nothing readable";
}

async function fetchDroppedScryfallCard(lookup: DroppedCardLookup): Promise<ScryfallCard> {
  if (lookup.scryfallId || (lookup.set && lookup.cn)) {
    const res = await fetch("/api/scryfall/card_lookup", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(lookup),
    });
    const data = await res.json();

    if (!res.ok || !data.card) {
      throw new Error(data.error ?? `Dropped card lookup failed for ${describeDroppedLookup(lookup)}`);
    }

    return data.card;
  }

  if (!lookup.name) {
    if (lookup.moxfieldAssetUrl) {
      throw new Error("Moxfield image URLs do not include card name, set, or collector number. Drag the card link/row if possible, use Scryfall, or use Bulk Edit from a Moxfield export line.");
    }
    throw new Error(`Could not read set/collector number from the dropped card. Parsed ${describeDroppedLookup(lookup)}.`);
  }

  const params = new URLSearchParams({
    exact: lookup.name,
  });
  const { res, data } = await fetchScryfallJson<any>(`https://api.scryfall.com/cards/named?${params.toString()}`);

  if (!res.ok || data.object === "error") {
    throw new Error(`${lookup.name} was not found on Scryfall`);
  }

  return data;
}

function buildCardFromScryfall(card: ScryfallCard): Card {
  return {
    name: card.name,
    quant: 1,
    set: card.set,
    cn: card.collector_number,
    foil: card.finishes.includes("nonfoil") ? "nonfoil" : card.finishes[0] as Card["foil"],
    proxy: false,
    updatedAt: null,
    image: getCardImage(card),
    oracle: getCardOracle(card),
    tag: [],
    color: getCardColors(card),
    color_identity: WUBRG.filter(c => card.color_identity.includes(c)).join(""),
    type: card.type_line,
    cmc: card.cmc,
  };
}

type DisplayGame = Pick<SerializedGame, "date" | "format" | "result" | "numPlayers" | "turnNumber"> &
  Partial<Pick<SerializedGame, "_id" | "notes">>;
type DeckDetailsData = Pick<Deck, "_id" | "name" | "format" | "bracket" | "owner" | "isPublic" | "link" |
  "notes" | "cards" | "sideboard" | "wishlist" | "maybeboard"> & { changes: Pick<Deck["changes"][number], "cardIn" | "cardOut">[] };
type PublicDeck = NonNullable<Awaited<ReturnType<typeof deckData.findPublicDeck>>>;

function displayCard(card: PublicDeck["cards"][number]): Card {
  return { ...card, proxy: card.proxy === true, updatedAt: null };
}

export default function DeckDetails({ publicDeck }: { publicDeck?: PublicDeck }) {
  const { data: account } = useSession();
  const session = publicDeck ? null : account;

  const { deck_id: routeDeckId } = useParams();
  const deckId = Array.isArray(routeDeckId) ? routeDeckId[0] : routeDeckId;
  const [ deck, setDeck ] = useState<DeckDetailsData | null>(null);
  const [ piles, setPiles ] = useState<CardPile[] | null>(null);
  const [ sidePiles, setSidePiles ] = useState<CardPile[] | null>(null);
  const [ maybePiles, setMaybePiles ] = useState<CardPile[] | null>(null);
  const [ wishPiles, setWishPiles ] = useState<CardPile[] | null>(null);
  const [ loadingDeck, setLoadingDeck ] = useState(true);

  const [ showFindModal, setShowFindModal ] = useState<boolean>(false);
  const [ showBulkEditModal, setShowBulkEditModal ] = useState<boolean>(false);
  const [ showExportModal, setShowExportModal ] = useState<boolean>(false);
  const [ showDeckActions, setShowDeckActions ] = useState<boolean>(false);
  const [ showFindSideModal, setShowFindSideModal ] = useState<boolean>(false);
  const [ showFindMaybeModal, setShowFindMaybeModal ] = useState<boolean>(false);
  const [ showFindWishModal, setShowFindWishModal ] = useState<boolean>(false);
  const [ update, sendUpdate ] = useState(0);
  const [ availableProxyKeys, setAvailableProxyKeys ] = useState<string[]>([]);
  const [ availableProxyLocations, setAvailableProxyLocations ] = useState<Record<string, string[]>>({});
  const [ ownedMaybeboardKeys, setOwnedMaybeboardKeys ] = useState<string[]>([]);
  const [ ownedMaybeboardLocations, setOwnedMaybeboardLocations ] = useState<Record<string, string[]>>({});
  const [ ownedDeckCardKeys, setOwnedDeckCardKeys ] = useState<string[]>([]);
  const [ ownedDeckCardLocations, setOwnedDeckCardLocations ] = useState<Record<string, string[]>>({});
  const [ proxyUsdTotal, setProxyUsdTotal ] = useState<number | null>(null);
  const [ checkingProxies, setCheckingProxies ] = useState(false);
  const [ checkingCollection, setCheckingCollection ] = useState(false);
  const [ highlightGameChangers, setHighlightGameChangers ] = useState(false);
  const [ gameChangerCardKeys, setGameChangerCardKeys ] = useState<Set<string>>(new Set());
  const [ plannedCardOut, setPlannedCardOut ] = useState("");
  const [ plannedCardIn, setPlannedCardIn ] = useState("");
  const [ savingPlannedChange, setSavingPlannedChange ] = useState(false);
  const [ plannedSwapTargets, setPlannedSwapTargets ] = useState<Record<number, Exclude<DeckSection, "cards">>>({});
  const [ executingPlannedChanges, setExecutingPlannedChanges ] = useState<Record<number, boolean>>({});
  const [ plannedChangeError, setPlannedChangeError ] = useState("");
  const [ dragTarget, setDragTarget ] = useState<CollectionTypeOption | null>(null);
  const [ dropError, setDropError ] = useState("");
  const [ cardGroupMode, setCardGroupMode ] = useState<CardGroupMode>("tags");
  const [ cardSortMode, setCardSortMode ] = useState<CardSortMode>("cmc");
  const [recentGames, setRecentGames] = useState<DisplayGame[]>([]);
  const [showAddGame, setShowAddGame] = useState(false);
  const [gamesRevision, setGamesRevision] = useState(0);
  const [gamesError, setGamesError] = useState("");
  const [gameStats, setGameStats] = useState<GameStats | null>(null);
  const [gamesLoading, setGamesLoading] = useState(false);
  const [deckLoadedForId, setDeckLoadedForId] = useState<string | null>(null);

  const performanceCards = deck ? [...deck.cards, ...deck.sideboard, ...deck.maybeboard, ...deck.wishlist] : [];
  const { enabled: showPerformance, summaries: performanceSummaries } = useCardPerformanceMarkers(performanceCards, publicDeck ? undefined : deckId);

  const performanceMarkerForName = (cardName: string | null) => {
    const card = findCard(performanceCards, cardName);
    const performance = card ? performanceSummaries[`${card.set}|${card.cn}`] : undefined;
    if (!showPerformance || !performance || performance.score === 0) return null;
    return (
      <span className={performance.score > 0 ? "ml-1 font-bold text-green-700" : "ml-1 font-bold text-red-700"}>
        {performance.score > 0 ? "\u25B2" : "\u25BC"} {Math.abs(performance.score)}
      </span>
    );
  };

  const [selectedCard, setSelectedCard] = useState<Card | null>(null);
  const [selectedCardCollectionType, setSelectedCardCollectionType] = useState<CollectionTypeOption | null>(null);
  const [hoveredCard, setHoveredCard] = useState<Card | null>(null);
  const [selectedManaValue, setSelectedManaValue] = useState<number | null>(null);

  const gameBreakdown = useMemo<GameBreakdownColumn[]>(() => [
    {
      key: "2",
      label: "2 Players",
      games: recentGames.filter(game => game.numPlayers === 2),
      expectedWinRate: 50,
    },
    {
      key: "3",
      label: "3 Players",
      games: recentGames.filter(game => game.numPlayers === 3),
      expectedWinRate: 100 / 3,
    },
    {
      key: "4",
      label: "4 Players",
      games: recentGames.filter(game => game.numPlayers === 4),
      expectedWinRate: 25,
    },
    {
      key: "5",
      label: "5+ Players",
      games: recentGames.filter(game => game.numPlayers >= 5),
      expectedWinRate: 20,
    },
    {
      key: "total",
      label: "Total",
      games: recentGames,
      expectedWinRate: null,
    },
  ], [recentGames]);

  const manaCurve = useMemo(() => getManaCurve(deck?.cards ?? []), [deck?.cards]);
  const selectedManaBucket = manaCurve.find(bucket => bucket.manaValue === selectedManaValue)
    ?? manaCurve.find(bucket => bucket.total > 0)
    ?? manaCurve[0];
  const selectedManaGroups = selectedManaBucket ? groupManaCurveCards(selectedManaBucket.cards) : [];
  const maxManaCurveCount = Math.max(1, ...manaCurve.map(bucket => bucket.total));

  useEffect(() => {
    if (manaCurve.length === 0) {
      setSelectedManaValue(null);
      return;
    }

    if (selectedManaValue === null || !manaCurve.some(bucket => bucket.manaValue === selectedManaValue)) {
      setSelectedManaValue(manaCurve.find(bucket => bucket.total > 0)?.manaValue ?? manaCurve[0].manaValue);
    }
  }, [manaCurve, selectedManaValue]);

  useEffect(() => {
    if (!deckId) return;

    const groupCards = (cards: Card[]) => {
      switch (cardGroupMode) {
        case "type":
          return groupCardsByType(cards, cardSortMode);
        case "mana":
          return groupCardsByManaValue(cards, cardSortMode);
        case "tags":
        default:
          return groupCardsByTags(cards, cardSortMode);
      }
    };

    if (publicDeck) {
      const cards = publicDeck.cards.map(displayCard);
      const sideboard = (publicDeck.sideboard ?? []).map(displayCard);
      const maybeboard = (publicDeck.maybeboard ?? []).map(displayCard);
      const wishlist = (publicDeck.wishlist ?? []).map(displayCard);
      setDeck({ ...publicDeck, cards, sideboard, isPublic: true, notes: "",
        changes: publicDeck.changes ?? [], maybeboard, wishlist });
      setMaybePiles(publicDeck.maybeboard ? groupCards(maybeboard) : null);
      setWishPiles(publicDeck.wishlist ? groupCards(wishlist) : null);
      setRecentGames(publicDeck.games ?? []);
      setGameStats(publicDeck.stats ?? null);
      setPiles(groupCards(cards));
      setSidePiles(groupCards(sideboard));
      setLoadingDeck(false);
      return;
    }

    const fetchDeck = async () => {
      try {
        const res = await fetch(`/api/decks/${deckId}`);
        if (!res.ok) throw new Error(`Failed to fetch deck`);
        const { foundDeck } = await res.json();
        setDeck(foundDeck);
        setPiles(groupCards(foundDeck.cards));
        setSidePiles(groupCards(foundDeck.sideboard));
        setMaybePiles(groupCards(foundDeck.maybeboard));
        setWishPiles(groupCards(foundDeck.wishlist));
        setDeckLoadedForId(deckId.toString());
        setAvailableProxyKeys([]);
        setAvailableProxyLocations({});
        setOwnedMaybeboardKeys([]);
        setOwnedMaybeboardLocations({});
        setOwnedDeckCardKeys([]);
        setOwnedDeckCardLocations({});
        setProxyUsdTotal(null);
      } catch (error) {
        console.error(`Error fetching deck:`, error);
      } finally {
        setLoadingDeck(false);
      }
    }

    fetchDeck();
  }, [ deckId, update, cardGroupMode, cardSortMode, publicDeck ]);

  const syncGameChangerCards = async () => {
    if (!deck) return;

    const uniqueCards = Array.from(new Map(
      [...deck.cards, ...deck.sideboard, ...deck.maybeboard, ...deck.wishlist]
        .map(card => [`${card.set}|${card.cn}`, card] as const))
      .values()
    );

    const keys: string[] = [];

    for (const card of uniqueCards) {
      try {
        const res = await fetch("/api/scryfall/card_lookup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: card.name,
            set: card.set,
            cn: card.cn,
          }),
        });

        if (!res.ok) {
          await new Promise(resolve => setTimeout(resolve, 150));
          continue;
        }

        const data = await res.json();
        if (data?.card?.game_changer) {
          keys.push(`${card.set}|${card.cn}`);
        }
      } catch {
        // Ignore lookup failures for this refresh pass.
      }

      await new Promise(resolve => setTimeout(resolve, 150));
    }

    setGameChangerCardKeys(new Set(keys));
  };

  useEffect(() => {
    if (publicDeck || !deckId || deckLoadedForId !== deckId) return;

    const url = `/api/games?deckId=${encodeURIComponent(deckId)}`;
    const controller = new AbortController();
    async function fetchDeckGames() {
      setGamesLoading(true);
      setGamesError("");
      try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) throw new Error("Failed to fetch games");
        const { games, stats } = await res.json();
        if (controller.signal.aborted) return;
        setRecentGames(games ?? []);
        setGameStats(stats ?? null);
      } catch {
        if (!controller.signal.aborted) setGamesError("Could not load game history.");
      } finally {
        if (!controller.signal.aborted) setGamesLoading(false);
      }
    }

    fetchDeckGames();
    return () => controller.abort();
  }, [deckId, deckLoadedForId, gamesRevision, publicDeck]);

  if (loadingDeck) return <p>Loading...</p>;
  if (!deck) return <p>Deck not found</p>;

  const checkAvailableProxies = async () => {
    setCheckingProxies(true);

    try {
      const res = await fetch(`/api/decks/${deckId}/available_proxies`);
      if (!res.ok) throw new Error("Failed to check proxies");
      const { availableProxyKeys, availableProxyLocations, ownedMaybeboardKeys, ownedMaybeboardLocations, proxyUsdTotal } = await res.json();
      setAvailableProxyKeys(availableProxyKeys);
      setAvailableProxyLocations(availableProxyLocations ?? {});
      setOwnedMaybeboardKeys(ownedMaybeboardKeys ?? []);
      setOwnedMaybeboardLocations(ownedMaybeboardLocations ?? {});
      setProxyUsdTotal(typeof proxyUsdTotal === "number" ? proxyUsdTotal : 0);
    } catch (error) {
      console.error("Error checking proxies:", error);
    } finally {
      setCheckingProxies(false);
    }
  };

  const checkCollectionCards = async () => {
    setCheckingCollection(true);

    try {
      const res = await fetch(`/api/decks/${deckId}/available_proxies?includeDeckCards=true`);
      if (!res.ok) throw new Error("Failed to check collection");
      const { ownedDeckCardKeys, ownedDeckCardLocations } = await res.json();
      setOwnedDeckCardKeys(ownedDeckCardKeys ?? []);
      setOwnedDeckCardLocations(ownedDeckCardLocations ?? {});
    } catch (error) {
      console.error("Error checking collection:", error);
    } finally {
      setCheckingCollection(false);
    }
  };

  const deckCardNames = Array.from(new Set(deck.cards.map(card => card.name))).sort((a, b) => a.localeCompare(b));
  const mainDeckCardNames = deck.cards.map(card => card.name);
  const isEdhDeck = (deck.format ?? "").trim().toLowerCase() === "edh";
  const plannedSwapInCardNames = deck.changes
    .map(change => change.cardIn)
    .filter((cardName): cardName is string => Boolean(cardName?.trim()));
  const maybeboardCardNames = Array.from(new Set([
    ...deck.maybeboard.map(card => card.name),
    ...deck.wishlist.map(card => card.name),
  ])).sort((a, b) => a.localeCompare(b));

  const selectCardFromCollection = (card: Card, collectionType: CollectionTypeOption) => {
    setSelectedCard(card);
    setSelectedCardCollectionType(collectionType);
  };

  const addDroppedCard = async (event: DragEvent, collectionType: CollectionTypeOption) => {
    event.preventDefault();
    setDragTarget(null);
    if (publicDeck) return;
    setDropError("");

    try {
      const droppedCardLookup = getDroppedCardLookup(event);
      const scryfallCard = await fetchDroppedScryfallCard(droppedCardLookup);
      const card = buildCardFromScryfall(scryfallCard);
      const res = await fetch(`/api/collection/${collectionType}/add_card`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(card),
      });

      if (!res.ok) throw new Error(`Could not add ${card.name}`);
      sendUpdate(update + 1);
    } catch {
      setDropError("Couldn't import card from image.");
    }
  };

  const dropTargetClass = (collectionType: CollectionTypeOption) => (
    dragTarget === collectionType ? "ring-4 ring-indigo-300 ring-offset-2 ring-offset-teal-900" : ""
  );

  const addPlannedChange = async () => {
    setSavingPlannedChange(true);
    setPlannedChangeError("");

    try {
      const res = await fetch(`/api/decks/${deckId}/planned_changes`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          cardOut: plannedCardOut,
          cardIn: plannedCardIn,
        }),
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error ?? "Failed to add planned swap");
      }

      setPlannedCardOut("");
      setPlannedCardIn("");
      sendUpdate(update + 1);
    } catch (error) {
      setPlannedChangeError(error instanceof Error ? error.message : "Failed to add planned swap");
    } finally {
      setSavingPlannedChange(false);
    }
  };

  const applyPlannedSwap = async (changeIndex: number, targetSection: Exclude<DeckSection, "cards">) => {
    setPlannedChangeError("");

    try {
      const res = await fetch(`/api/decks/${deckId}/planned_changes`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "apply",
          changeIndex,
          targetSection,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? "Failed to apply planned swap");
      }

      sendUpdate(update + 1);
    } catch (error) {
      setPlannedChangeError(error instanceof Error ? error.message : "Failed to apply planned swap");
      throw error;
    }
  };

  const makePlannedSwap = async (changeIndex: number) => {
    const targetSection = plannedSwapTargets[changeIndex] ?? "maybeboard";
    setExecutingPlannedChanges(current => ({ ...current, [changeIndex]: true }));

    try {
      await applyPlannedSwap(changeIndex, targetSection);
    } finally {
      setExecutingPlannedChanges(current => ({ ...current, [changeIndex]: false }));
    }
  };

  const makeAllMarkedSwaps = async () => {
    if (deck.changes.length === 0) return;

    setPlannedChangeError("");

    try {
      for (let index = 0; index < deck.changes.length; index += 1) {
        const change = deck.changes[index];
        const targetSection = plannedSwapTargets[index] ?? (findPlannedSwapSourceSection(deck, change.cardIn ?? "") === "maybeboard" ? "wishlist" : "maybeboard");
        setExecutingPlannedChanges(current => ({ ...current, [index]: true }));
        await applyPlannedSwap(index, targetSection);
        setExecutingPlannedChanges(current => ({ ...current, [index]: false }));
      }
    } catch (error) {
      setPlannedChangeError(error instanceof Error ? error.message : "Failed to apply marked swaps");
    }
  };

  const removePlannedChange = async (changeIndex: number) => {
    setPlannedChangeError("");

    try {
      const res = await fetch(`/api/decks/${deckId}/planned_changes`, {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ changeIndex }),
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error ?? "Failed to remove planned swap");
      }

      sendUpdate(update + 1);
    } catch (error) {
      setPlannedChangeError(error instanceof Error ? error.message : "Failed to remove planned swap");
    }
  };

  return (
    <div className="flex flex-col min-h-screen bg-teal-900">
      <RegalsMagicHeader 
        showBack={true}
        backUrl="/decks"
        backText="Decks"
      />

      {/* Deck Info Centered, Settings Button Right */}
      <div className="relative py-4">
        {/* Centered Deck Info */}
        <div className="text-center mx-auto">
          <h1 className="text-xl font-bold">{deck.name}</h1>
          <p>Owner: {deck.owner}</p>
          <p>Format: {deckFormatLabel(deck)}</p>
        </div>

        {/* Settings Button on the Right */}
        {session && authorization.canAddDecks(session.user?.permissionLevel) && 
          <a
            href={`/decks/${deck._id}/settings`}
            className="absolute right-6 top-1/2 transform -translate-y-1/2 bg-gray-200 text-black px-4 py-2 rounded hover:bg-gray-300 transition"
          >
            Settings
          </a>
        }
      </div>

      {dropError && (
        <div className="fixed right-4 top-4 z-[300] max-w-sm rounded border border-red-300 bg-red-50 px-4 py-3 text-sm font-medium text-red-800 shadow-lg">
          <button
            onClick={() => setDropError("")}
            className="absolute right-2 top-1 text-lg leading-none"
            aria-label="Dismiss import error"
          >
            x
          </button>
          <p className="pr-5">{dropError}</p>
        </div>
      )}

      {deck.notes?.trim() && (
        <section className="mx-auto mb-4 w-full max-w-4xl px-4 text-left">
          <div className="rounded bg-teal-950/40 p-4 text-teal-50">
            <div className="mb-2 flex items-center justify-between gap-3">
              <h2 className="text-lg font-semibold">Notes</h2>
              {session && authorization.canAddDecks(session.user?.permissionLevel) && (
                <a
                  href={`/decks/${deck._id}/settings`}
                  className="rounded bg-indigo-600 px-3 py-1 text-sm text-white hover:bg-indigo-700"
                >
                  Edit
                </a>
              )}
            </div>
            <p className="whitespace-pre-wrap text-sm leading-6">{deck.notes}</p>
          </div>
        </section>
      )}

      { piles && (<div 
        className={`text-center rounded ${dropTargetClass(`decks+${deckId}`)}`}
        onDragOver={(e) => {
          e.preventDefault();
          if (!publicDeck) setDragTarget(`decks+${deckId}`);
        }}
        onDragLeave={() => setDragTarget(null)}
        onDrop={(e) => addDroppedCard(e, `decks+${deckId}`)}
      >
        <div className="mb-1 mt-1 ml-5 flex flex-col items-center gap-2 sm:flex-row sm:justify-center">
          <p className="text-lg">{`Decklist (${countCards(deck.cards)})`}</p>
          <label className="flex items-center gap-2 rounded bg-teal-950/40 px-2 py-1 text-sm text-teal-50">
            <span>Group by</span>
            <select
              value={cardGroupMode}
              onChange={(e) => setCardGroupMode(e.target.value as CardGroupMode)}
              className="rounded border border-teal-700 bg-teal-100 px-2 py-1 text-black"
            >
              <option value="tags">Tags</option>
              <option value="type">Type</option>
              <option value="mana">Mana value</option>
            </select>
          </label>
          <label className="flex items-center gap-2 rounded bg-teal-950/40 px-2 py-1 text-sm text-teal-50">
            <span>Sort by</span>
            <select
              value={cardSortMode}
              onChange={(e) => setCardSortMode(e.target.value as CardSortMode)}
              className="rounded border border-teal-700 bg-teal-100 px-2 py-1 text-black"
            >
              <option value="name">Name</option>
              <option value="cmc">Mana value</option>
            </select>
          </label>
        </div>
        {session && authorization.canAddCardsToCollection(session.user?.permissionLevel) && 
          <div className="mb-1 mt-1 ml-5 flex justify-center gap-2">
            <button
              onClick={() => setShowFindModal(true)}
              className="bg-indigo-600 text-white px-4 py-2 rounded hover:bg-indigo-700"
            >
              + Add a Card
            </button>
            <button
              onClick={() => setShowBulkEditModal(true)}
              className="bg-indigo-600 text-white px-4 py-2 rounded hover:bg-indigo-700"
            >
              Bulk Edit
            </button>
            <button
              onClick={() => setShowExportModal(true)}
              className="bg-emerald-600 text-white px-4 py-2 rounded hover:bg-emerald-700"
            >
              Export
            </button>
            <button
              onClick={checkAvailableProxies}
              disabled={checkingProxies}
              className="bg-indigo-600 text-white px-4 py-2 rounded hover:bg-indigo-700 disabled:bg-gray-400"
            >
              {checkingProxies ? "Checking..." : "Check Proxies"}
            </button>
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowDeckActions(current => !current)}
                className="h-10 rounded bg-indigo-600 px-3 text-white hover:bg-indigo-700"
                aria-label="More deck actions"
                aria-expanded={showDeckActions}
              >
                ...
              </button>
              {showDeckActions && (
                <div className="absolute right-0 top-11 z-50 w-48 rounded border border-teal-700 bg-teal-950 p-1 text-left shadow-xl">
                  <button
                    type="button"
                    onClick={() => {
                      setShowDeckActions(false);
                      checkCollectionCards();
                    }}
                    disabled={checkingCollection}
                    className="w-full rounded px-3 py-2 text-left text-sm text-white hover:bg-teal-800 disabled:text-gray-400"
                  >
                    {checkingCollection ? "Checking..." : "Check Collection"}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const nextValue = !highlightGameChangers;
                      setHighlightGameChangers(nextValue);
                      setShowDeckActions(false);

                      if (nextValue) {
                        await syncGameChangerCards();
                      }
                    }}
                    className="w-full rounded px-3 py-2 text-left text-sm text-white hover:bg-teal-800"
                  >
                    {highlightGameChangers ? "Hide game changers" : "Highlight game changers"}
                  </button>
                </div>
              )}
            </div>
            {proxyUsdTotal !== null && (
              <span className="rounded bg-teal-100 px-4 py-2 text-sm font-semibold text-teal-950">
                {`Proxy total: $${proxyUsdTotal.toFixed(2)}`}
              </span>
            )}
          </div>
        }
        <CardPiles 
          piles={piles}
           deckId={publicDeck ? undefined : deckId}
          setSelectedCard={(card) => selectCardFromCollection(card, `decks+${deckId}`)}
          setHoveredCard={setHoveredCard}
          availableProxyKeys={availableProxyKeys}
          availableProxyLocations={availableProxyLocations}
          ownedCardKeys={ownedDeckCardKeys}
          ownedCardLocations={ownedDeckCardLocations}
          highlightGameChangerCards={highlightGameChangers}
          gameChangerCardKeys={gameChangerCardKeys}
        /> 
      </div>) }

      { sidePiles && (<div 
        className={`text-center rounded ${dropTargetClass(`decks+sideboard+${deckId}`)}`}
        onDragOver={(e) => {
          e.preventDefault();
          if (!publicDeck) setDragTarget(`decks+sideboard+${deckId}`);
        }}
        onDragLeave={() => setDragTarget(null)}
        onDrop={(e) => addDroppedCard(e, `decks+sideboard+${deckId}`)}
      >
        <p className="text-lg ml-5">Sideboard</p>
        {session && authorization.canAddCardsToCollection(session.user?.permissionLevel) && 
          <div className="mb-1 mt-1 ml-5">
            <button
              onClick={() => setShowFindSideModal(true)}
              className="bg-indigo-600 text-white px-4 py-2 rounded hover:bg-indigo-700"
            >
              + Add a Card
            </button>
          </div>
        }
        <CardPiles 
          piles={sidePiles}
          deckId={publicDeck ? undefined : deckId}
          setSelectedCard={(card) => selectCardFromCollection(card, `decks+sideboard+${deckId}`)}
          setHoveredCard={setHoveredCard}
          highlightGameChangerCards={highlightGameChangers}
          gameChangerCardKeys={gameChangerCardKeys}
        /> 
      </div>) }

      {(!publicDeck || publicDeck.changes) && (
      <div className="mx-auto mb-6 w-full max-w-4xl px-4 text-center">
        <p className="text-lg ml-5">Planned Swaps</p>

        {session && authorization.canAddDecks(session.user?.permissionLevel) && (
          <div className="mx-auto mt-2 flex max-w-4xl flex-col gap-2 rounded bg-teal-950/40 p-4 text-left md:flex-row md:items-end">
            <label className="flex flex-1 flex-col gap-1 text-sm">
              <span>Out of deck</span>
              <select
                value={plannedCardOut}
                onChange={(e) => setPlannedCardOut(e.target.value)}
                className="rounded border border-teal-700 bg-teal-100 px-3 py-2 text-black"
              >
                <option value="">Choose card</option>
                {deckCardNames.map(cardName => (
                  <option key={cardName} value={cardName}>{cardName}</option>
                ))}
              </select>
            </label>

            <label className="flex flex-1 flex-col gap-1 text-sm">
              <span>Into deck</span>
              <select
                value={plannedCardIn}
                onChange={(e) => setPlannedCardIn(e.target.value)}
                className="rounded border border-teal-700 bg-teal-100 px-3 py-2 text-black"
              >
                <option value="">Choose maybeboard card</option>
                {maybeboardCardNames.map(cardName => (
                  <option key={cardName} value={cardName}>{cardName}</option>
                ))}
              </select>
            </label>

            <button
              onClick={addPlannedChange}
              disabled={savingPlannedChange || !plannedCardOut || !plannedCardIn.trim()}
              className="whitespace-nowrap bg-indigo-600 text-white px-4 py-2 rounded hover:bg-indigo-700 disabled:bg-gray-400"
            >
              {savingPlannedChange ? "Saving..." : "Add Swap"}
            </button>
          </div>
        )}

        {deck.changes.length > 0 && session && authorization.canAddDecks(session.user?.permissionLevel) && (
          <div className="mt-3 flex justify-end">
            <button
              type="button"
              onClick={makeAllMarkedSwaps}
              className="rounded bg-emerald-600 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-500"
            >
              Make all marked swaps
            </button>
          </div>
        )}

        {plannedChangeError && (
          <p className="mx-auto mt-2 max-w-3xl rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
            {plannedChangeError}
          </p>
        )}

        <div className="mx-auto mt-3 grid max-w-5xl grid-cols-1 gap-3">
          {deck.changes.length === 0 ? (
            <p className="rounded border border-teal-700/60 px-3 py-4 text-sm text-teal-100/80">
              No planned swaps yet.
            </p>
          ) : (
            deck.changes.map((change, index) => {
              const outImage = findCardImage(deck.cards, change.cardOut);
              const inImage = findCardImage([...deck.maybeboard, ...deck.wishlist], change.cardIn);
              const defaultTarget = (() => {
                const sourceSection = findPlannedSwapSourceSection(deck, change.cardIn ?? "");
                return (["sideboard", "maybeboard", "wishlist"] as const).find(section => section !== sourceSection) ?? "maybeboard";
              })();
              const targetOptions = (["sideboard", "maybeboard", "wishlist"] as const).filter(section => section !== findPlannedSwapSourceSection(deck, change.cardIn ?? ""));
              const selectedTarget = plannedSwapTargets[index] ?? defaultTarget;

              return (
                <div key={`${change.cardOut}-${change.cardIn}-${index}`} className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto] items-center gap-3 rounded bg-teal-100 p-3 text-black shadow">
                  <div className="group relative min-w-0">
                    <p className="text-xs font-semibold uppercase text-red-700">Out</p>
                    <p className="font-medium break-words">{change.cardOut}{performanceMarkerForName(change.cardOut)}</p>
                    {outImage && (
                      <img
                        src={outImage}
                        alt={change.cardOut ?? "Card out"}
                        className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-2 hidden w-56 -translate-x-1/2 rounded-lg shadow-xl group-hover:block"
                      />
                    )}
                  </div>
                  <span className="text-lg font-bold">→</span>
                  <div className="group relative min-w-0">
                    <p className="text-xs font-semibold uppercase text-green-700">In</p>
                    <p className="font-medium break-words">{change.cardIn}{performanceMarkerForName(change.cardIn)}</p>
                    {inImage && (
                      <img
                        src={inImage}
                        alt={change.cardIn ?? "Card in"}
                        className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-2 hidden w-56 -translate-x-1/2 rounded-lg shadow-xl group-hover:block"
                      />
                    )}
                  </div>
                  {session && authorization.canAddDecks(session.user?.permissionLevel) && (
                    <div className="flex flex-col items-stretch justify-center gap-2">
                      <div className="flex gap-2">
                        <button
                          onClick={() => makePlannedSwap(index)}
                          disabled={executingPlannedChanges[index]}
                          className="flex-1 rounded bg-emerald-700 px-3 py-1 text-sm text-white hover:bg-emerald-600 disabled:bg-gray-400"
                        >
                          {executingPlannedChanges[index] ? "Applying..." : "Swap"}
                        </button>
                        <button
                          onClick={() => removePlannedChange(index)}
                          className="flex-1 rounded bg-red-700 px-3 py-1 text-sm text-white hover:bg-red-600"
                        >
                          Remove
                        </button>
                      </div>
                      <select
                        value={selectedTarget}
                        onChange={(e) => setPlannedSwapTargets(current => ({ ...current, [index]: e.target.value as Exclude<DeckSection, "cards"> }))}
                        className="rounded border border-teal-700 bg-white px-2 py-1 text-sm text-black"
                      >
                        {targetOptions.map(option => (
                          <option key={option} value={option}>{plannedSwapTargetLabels[option]}</option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      )}

      { maybePiles && (<div 
        className={`text-center rounded ${dropTargetClass(`decks+maybeboard+${deckId}`)}`}
        onDragOver={(e) => {
          e.preventDefault();
          if (!publicDeck) setDragTarget(`decks+maybeboard+${deckId}`);
        }}
        onDragLeave={() => setDragTarget(null)}
        onDrop={(e) => addDroppedCard(e, `decks+maybeboard+${deckId}`)}
      >
        <p className="text-lg ml-5">Physical Maybeboard</p>
        {session && authorization.canAddCardsToCollection(session.user?.permissionLevel) && 
          <div className="mb-1 mt-1 ml-5">
            <button
              onClick={() => setShowFindMaybeModal(true)}
              className="bg-indigo-600 text-white px-4 py-2 rounded hover:bg-indigo-700"
            >
              + Add a Card
            </button>
          </div>
        }
        <CardPiles 
          piles={maybePiles}
          deckId={publicDeck ? undefined : deckId}
          setSelectedCard={(card) => selectCardFromCollection(card, `decks+maybeboard+${deckId}`)}
          setHoveredCard={setHoveredCard}
          highlightCardNames={isEdhDeck ? mainDeckCardNames : []}
          highlightGreenCardNames={plannedSwapInCardNames}
          highlightGameChangerCards={highlightGameChangers}
          gameChangerCardKeys={gameChangerCardKeys}
        /> 
      </div>) }

      { wishPiles && (<div 
        className={`text-center rounded ${dropTargetClass(`decks+wishlist+${deckId}`)}`}
        onDragOver={(e) => {
          e.preventDefault();
          if (!publicDeck) setDragTarget(`decks+wishlist+${deckId}`);
        }}
        onDragLeave={() => setDragTarget(null)}
        onDrop={(e) => addDroppedCard(e, `decks+wishlist+${deckId}`)}
      >
        <p className="text-lg ml-5">Online Maybeboard</p>
        {session && authorization.canAddCardsToCollection(session.user?.permissionLevel) && 
          <div className="mb-1 mt-1 ml-5">
            <button
              onClick={() => setShowFindWishModal(true)}
              className="bg-indigo-600 text-white px-4 py-2 rounded hover:bg-indigo-700"
            >
              + Add a Card
            </button>
          </div>
        }
        <CardPiles 
          piles={wishPiles}
          deckId={publicDeck ? undefined : deckId}
          setSelectedCard={(card) => selectCardFromCollection(card, `decks+wishlist+${deckId}`)}
          setHoveredCard={setHoveredCard}
          highlightCardNames={isEdhDeck ? mainDeckCardNames : []}
          highlightGreenCardNames={plannedSwapInCardNames}
          ownedCardKeys={ownedMaybeboardKeys}
          ownedCardLocations={ownedMaybeboardLocations}
          highlightGameChangerCards={highlightGameChangers}
          gameChangerCardKeys={gameChangerCardKeys}
        /> 
      </div>) }

      <section className="mx-auto mb-6 mt-4 w-full max-w-7xl px-4 text-left">
        <div className="rounded bg-teal-950/40 p-4 text-teal-50">
          <div className="mb-4 flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 className="text-lg font-semibold">Mana Curve</h2>
              <p className="text-sm text-teal-100/80">{`${manaCurve.reduce((sum, bucket) => sum + bucket.total, 0)} nonland cards`}</p>
            </div>
            {selectedManaBucket && (
              <p className="text-sm text-teal-100/80">{`Mana value ${selectedManaBucket.manaValue}: ${selectedManaBucket.total} cards`}</p>
            )}
          </div>

          <div className="grid gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(320px,0.85fr)]">
            <div className="app-scrollbar overflow-x-auto rounded bg-teal-900/70 p-4">
              <div className="flex min-w-[680px] items-end gap-3 border-b border-l border-teal-200/50 px-2 pb-2 pt-6">
                {manaCurve.map(bucket => {
                  const permanentHeight = `${Math.max(2, (bucket.permanents / maxManaCurveCount) * 190)}px`;
                  const spellHeight = `${Math.max(2, (bucket.spells / maxManaCurveCount) * 190)}px`;
                  const isSelected = selectedManaBucket?.manaValue === bucket.manaValue;

                  return (
                    <button
                      key={bucket.manaValue}
                      type="button"
                      onClick={() => setSelectedManaValue(bucket.manaValue)}
                      className="group flex h-60 flex-1 min-w-10 flex-col items-center justify-end gap-2 text-teal-100 outline-none"
                      aria-label={`Show mana value ${bucket.manaValue} cards`}
                    >
                      <div className={`flex h-48 w-full max-w-9 flex-col justify-end overflow-hidden rounded-t border bg-teal-950/60 ${isSelected ? "border-fuchsia-500 ring-2 ring-fuchsia-500/70" : "border-teal-100/20 group-hover:border-white"}`}>
                        {bucket.spells > 0 && (
                          <div
                            className="w-full bg-slate-300 transition"
                            style={{ height: spellHeight }}
                            title={`${bucket.spells} spells`}
                          />
                        )}
                        {bucket.permanents > 0 && (
                          <div
                            className="w-full bg-violet-400 transition"
                            style={{ height: permanentHeight }}
                            title={`${bucket.permanents} permanents`}
                          />
                        )}
                      </div>
                      <span className={`text-xs ${isSelected ? "font-bold text-white" : "text-teal-100/80"}`}>
                        {bucket.manaValue}
                      </span>
                    </button>
                  );
                })}
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-4 text-xs text-teal-100/90">
                <span className="flex items-center gap-2"><span className="h-3 w-3 rounded-sm bg-violet-400" />Permanents</span>
                <span className="flex items-center gap-2"><span className="h-3 w-3 rounded-sm bg-slate-300" />Spells</span>
                <span className="flex items-center gap-2"><span className="h-3 w-3 rounded-sm bg-fuchsia-500" />Selected</span>
              </div>
            </div>

            <div className="rounded bg-teal-900/70 p-4">
              {selectedManaGroups.length === 0 ? (
                <p className="text-sm text-teal-100/70">No nonland cards at this mana value.</p>
              ) : (
                <div className="space-y-4">
                  {selectedManaGroups.map(group => (
                    <div key={group.label}>
                      <h3 className="border-b border-teal-700/70 pb-1 text-sm font-semibold">
                        {`${group.label} (${group.total})`}
                      </h3>
                      <div className="divide-y divide-teal-800/80">
                        {group.cards.map(card => (
                          <button
                            key={`${card.set}|${card.cn}`}
                            type="button"
                            onClick={() => selectCardFromCollection(card, `decks+${deckId}`)}
                            onMouseEnter={() => setHoveredCard(card)}
                            className="grid w-full grid-cols-[2rem_1fr_auto] items-center gap-2 px-1 py-2 text-left text-sm hover:bg-teal-800/80"
                          >
                            <span className="text-right text-teal-100/70">{card.quant}</span>
                            <span className="font-medium text-white">{card.name}</span>
                            <span className="rounded bg-teal-100/10 px-2 py-0.5 text-xs text-teal-100/80">
                              {(card.type ?? "Unknown").split(" - ")[0]}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {(!publicDeck || publicDeck.games) && <>
      <section className="mx-auto mb-6 mt-4 w-full max-w-7xl px-4 text-left">
        <div className="rounded bg-teal-950/40 p-4 text-teal-50">
          <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-lg font-semibold">Games</h2>
              {gamesLoading && (
                <p className="text-sm text-teal-100/80">Loading game history...</p>
              )}
              {gamesError && <p role="alert" className="text-sm text-red-300">{gamesError}</p>}
              {gameStats && (
                <p className="text-sm text-teal-100/80">
                  {`${gameStats.total} logged - ${gameStats.wins}/${gameStats.losses}/${gameStats.ties} - ${Math.round(gameStats.winRate * 100)}% win rate`}
                </p>
              )}
            </div>
            <div className="flex gap-2">
              {!publicDeck && <a
                href={`/games?deckId=${deckId}`}
                className="rounded bg-teal-100 px-3 py-1 text-sm text-teal-950 hover:bg-white"
              >
                View Games
              </a>}
              {deckId && session && authorization.canAddGames(session.user?.permissionLevel) && (
                <button
                  type="button"
                  onClick={() => setShowAddGame(true)}
                  className="rounded bg-indigo-600 px-3 py-1 text-sm text-white hover:bg-indigo-700"
                >
                  Add Game
                </button>
              )}
            </div>
          </div>
          <div className="app-scrollbar mb-3 overflow-x-auto rounded bg-teal-900/70">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead>
                <tr className="border-b border-teal-700/60">
                  <th className="px-3 py-2"></th>
                  {gameBreakdown.map(column => (
                    <th key={column.key} className="px-3 py-2 text-right font-semibold">
                      {column.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr className="border-b border-teal-800/70">
                  <th className="px-3 py-2 font-semibold">Win Percent</th>
                  {gameBreakdown.map(column => (
                    <td key={`${column.key}-win`} className="px-3 py-2 text-right">
                      {formatPercent(getWinPercent(column.games))}
                    </td>
                  ))}
                </tr>
                <tr className="border-b border-teal-800/70">
                  <th className="px-3 py-2 font-semibold">Over/Under</th>
                  {gameBreakdown.map(column => {
                    const winPercent = getWinPercent(column.games);
                    const overUnder = winPercent === null || column.expectedWinRate === null
                      ? null
                      : winPercent - column.expectedWinRate;

                    return (
                      <td key={`${column.key}-over-under`} className="px-3 py-2 text-right">
                        {formatPercent(overUnder)}
                      </td>
                    );
                  })}
                </tr>
                <tr>
                  <th className="px-3 py-2 font-semibold">Games Played</th>
                  {gameBreakdown.map(column => (
                    <td key={`${column.key}-played`} className="px-3 py-2 text-right">
                      {column.games.length}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
          {recentGames.length === 0 ? (
            <p className="text-sm text-teal-100/70">No games logged for this deck yet.</p>
          ) : (
            <div className="app-scrollbar overflow-x-auto rounded bg-teal-900/70">
              <table className="w-full min-w-[920px] text-left text-sm">
                <thead className="border-b border-teal-700/60 text-teal-100">
                  <tr>
                    <th className="px-3 py-2">Date</th>
                    <th className="px-3 py-2">Format</th>
                    <th className="px-3 py-2">Result</th>
                    <th className="px-3 py-2">Players</th>
                    <th className="px-3 py-2">Turn</th>
                    {!publicDeck && <th className="px-3 py-2">Notes</th>}
                  </tr>
                </thead>
                <tbody>
                  {recentGames.map((game, index) => (
                    <tr key={game._id ?? index} className="border-b border-teal-800/70 last:border-0">
                      <td className="px-3 py-2">{game.date}</td>
                      <td className="px-3 py-2">{game.format}</td>
                      <td className="px-3 py-2">
                        <span className={`rounded px-2 py-1 text-xs font-semibold ${game.result === "win" ? "bg-emerald-600" : game.result === "loss" ? "bg-red-700" : "bg-sky-700"}`}>
                          {resultLabels[game.result]}
                        </span>
                      </td>
                      <td className="px-3 py-2">{game.numPlayers}</td>
                      <td className="px-3 py-2">{game.turnNumber ?? ""}</td>
                      {!publicDeck && <td className="max-w-md px-3 py-2">
                        <p className="whitespace-pre-wrap">{game.notes}</p>
                      </td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {showAddGame && deckId && (
        <GameFormModal
          initialDeck={{ _id: deckId, name: deck.name, format: deck.format, link: deck.link }}
          lockDeck
          onClose={() => setShowAddGame(false)}
          onSaved={() => setGamesRevision(current => current + 1)}
        />
      )}

      </>}

      {hoveredCard && (
        <aside className="fixed left-[calc((100vw-1468px)/2-22rem)] top-32 z-40 hidden w-80 rounded bg-gray-900/95 p-3 text-white shadow-xl min-[2200px]:block">
          <img
            src={hoveredCard.image}
            alt={hoveredCard.name}
            className="w-full rounded-2xl"
          />
          <div className="mt-3 text-center">
            <p className="font-semibold">{hoveredCard.name}</p>
            <p className="text-sm text-gray-300">{`${hoveredCard.set.toUpperCase()} ${hoveredCard.cn}`}</p>
            {hoveredCard.quant > 1 && <p className="text-sm text-gray-300">{`x${hoveredCard.quant}`}</p>}
          </div>
        </aside>
      )}

      {publicDeck && selectedCard && (
        <button
          type="button"
          aria-label="Close card preview"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-5"
          onClick={() => setSelectedCard(null)}
        >
          <img src={selectedCard.image} alt={selectedCard.name} className="max-h-full rounded-2xl" />
        </button>
      )}

      {!publicDeck && <>
      {selectedCard && selectedCardCollectionType && (
        <CardEditModal
          card={selectedCard}
          onClose={() => {
            setSelectedCard(null);
            setSelectedCardCollectionType(null);
          }}
          update={update}
          sendUpdate={sendUpdate}
          deckId={deckId?.toString() as string}
          collectionType={selectedCardCollectionType}
        />
      )}

      <CardAddSystem
        showFindModal={showFindModal}
        setShowFindModal={setShowFindModal}
        update={update}
        sendUpdate={sendUpdate}
        collection_type={`decks+${deckId}`}
      />

      <DeckBulkEditModal
        show={showBulkEditModal}
        onClose={() => setShowBulkEditModal(false)}
        deckId={deckId?.toString() as string}
        update={update}
        sendUpdate={sendUpdate}
        collectionType={`decks+${deckId}`}
      />

      <DeckExportModal
        show={showExportModal}
        onClose={() => setShowExportModal(false)}
        deck={deck}
      />

      <CardAddSystem
        showFindModal={showFindSideModal}
        setShowFindModal={setShowFindSideModal}
        update={update}
        sendUpdate={sendUpdate}
        collection_type={`decks+sideboard+${deckId}`}
      />

      <CardAddSystem
        showFindModal={showFindMaybeModal}
        setShowFindModal={setShowFindMaybeModal}
        update={update}
        sendUpdate={sendUpdate}
        collection_type={`decks+maybeboard+${deckId}`}
      />

      <CardAddSystem
        showFindModal={showFindWishModal}
        setShowFindModal={setShowFindWishModal}
        update={update}
        sendUpdate={sendUpdate}
        collection_type={`decks+wishlist+${deckId}`}
      />
      </>}
    </div>
  )
}
