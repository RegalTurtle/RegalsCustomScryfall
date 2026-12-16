import deckData from "@/data/decks";
import { authenticatedUserId } from "@/server/auth";
import { notFound, redirect } from "next/navigation";
import DeckDetails from "./DeckDetails";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false } };

export default async function DeckPage({ params }: { params: Promise<{ deck_id: string }> }) {
  const { deck_id } = await params;
  const userId = await authenticatedUserId();
  if (userId && await deckData.ownsDeck(userId, deck_id)) return <DeckDetails />;

  const deck = await deckData.findPublicDeck(deck_id);
  if (!deck && !userId) redirect("/login");
  if (!deck) notFound();

  return <DeckDetails publicDeck={deck} />;
}
