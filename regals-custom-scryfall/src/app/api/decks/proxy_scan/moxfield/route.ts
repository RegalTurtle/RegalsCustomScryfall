import { authenticatedUserId } from "@/server/auth";
import { NextRequest, NextResponse } from "next/server";
import { parseCardList } from "@/utils/proxyScan";

function getDeckId(value: string) {
  try {
    const url = new URL(value);
    if (url.hostname !== "www.moxfield.com" && url.hostname !== "moxfield.com") return null;
    const match = url.pathname.match(/\/decks\/([^/]+)/i);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

function getBoardCards(board: unknown): string[] {
  if (!board || typeof board !== "object") return [];
  return Object.values(board as Record<string, { card?: { name?: string }; quantity?: number }>).flatMap(entry => {
    const name = entry?.card?.name;
    const quantity = Number(entry?.quantity ?? 1);
    return name && quantity > 0 ? [`${quantity} ${name}`] : [];
  });
}

export async function POST(request: NextRequest) {
  if (!(await authenticatedUserId())) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  try {
    const { url } = await request.json() as { url?: string };
    const deckId = getDeckId(url ?? "");
    if (!deckId) return NextResponse.json({ error: "Enter a public Moxfield deck URL." }, { status: 400 });

    const response = await fetch(`https://api2.moxfield.com/v3/decks/all/${encodeURIComponent(deckId)}`, {
      headers: { Accept: "application/json", "User-Agent": "RegalsCustomScryfall/1.0" },
      next: { revalidate: 60 },
    });
    if (!response.ok) return NextResponse.json({ error: "Moxfield could not be loaded. Check that the deck is public." }, { status: 502 });

    const deck = await response.json() as { name?: string; boards?: Record<string, unknown> };
    const lines = Object.values(deck.boards ?? {}).flatMap(getBoardCards);
    return NextResponse.json({ deckName: deck.name ?? "Moxfield deck", cards: parseCardList(lines.join("\n")) });
  } catch (error) {
    console.error("Error importing Moxfield deck:", error);
    return NextResponse.json({ error: "Could not import that Moxfield deck." }, { status: 500 });
  }
}
