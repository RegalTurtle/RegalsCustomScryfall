import { ObjectId } from "mongodb";
import { Card, DeckChange, Game } from "@/types";

export interface PublicDeckOptions {
  proxies: boolean;
  maybeboards: boolean;
  plannedSwaps: boolean;
  games: boolean;
}

export interface Deck {
  publicOptions?: PublicDeckOptions;
  userId: ObjectId;
  /** Descriptive attribution; never used for authorization. */
  _id?: ObjectId;
  owner: string;
  link?: string;
  name: string;
  cards: Array<Card>;
  changes: Array<DeckChange>;
  lastUpdate: Date;
  notes: string;
  commander?: Card;
  colorId?: string;
  mainForColorIdentity?: boolean;
  format: string;
  bracket?: number;
  games: Array<Game>;
  wins: number;
  losses: number;
  sideboard: Card[];
  maybeboard: Card[];
  wishlist: Card[];
  isPublic?: boolean;
  together: boolean;
}
