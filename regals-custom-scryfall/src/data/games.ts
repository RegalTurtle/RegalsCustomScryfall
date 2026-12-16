import { ownedFilter, requireUserId } from "@/data/ownership";
import { games, decks } from "@/config/mongoCollections";
import { Game, GameCreateInput, GameResult, GameStats, SerializedGame } from "@/types";
import validation from "@/validation";
import { Collection, Filter, ObjectId } from "mongodb";

export const gameSortOrder = { date: -1, createdAt: -1, _id: -1 } as const;

type GameFilters = {
  deckId?: string;
  format?: string;
  result?: GameResult;
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
};

export type DeckGameOverviewStats = {
  gamesPlayed: number;
  winPercent: number | null;
};

function verifyGameResult(result: string): GameResult {
  result = validation.verifyStr(result, "result").toLowerCase();
  if (result !== "win" && result !== "loss" && result !== "tie") throw new Error("result must be win, loss, or tie");
  return result;
}

function verifyDateInput(date: string): string {
  date = validation.verifyStr(date, "date");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("date must be YYYY-MM-DD");
  return date;
}

function serializeGame(game: Game): SerializedGame {
  return {
    ...game,
    _id: game._id?.toString() ?? "",
    userId: game.userId.toString(),
    deckId: game.deckId?.toString(),
    createdAt: game.createdAt.toISOString(),
    updatedAt: game.updatedAt.toISOString(),
  };
}

function buildGameQuery(filters: GameFilters): Filter<Game> {
  const query: Filter<Game> = {};

  if (filters.deckId) {
    query.deckId = validation.verifyMongoId(filters.deckId);
  }

  if (filters.format) {
    query.format = validation.verifyStr(filters.format, "format");
  }

  if (filters.result) {
    query.result = verifyGameResult(filters.result);
  }

  const dateQuery: { $gte?: string; $lte?: string } = {};
  if (filters.dateFrom) dateQuery.$gte = verifyDateInput(filters.dateFrom);
  if (filters.dateTo) dateQuery.$lte = verifyDateInput(filters.dateTo);
  if (Object.keys(dateQuery).length > 0) query.date = dateQuery;

  return query;
}

const getGames = async (userId: ObjectId, filters: GameFilters = {}): Promise<SerializedGame[]> => {
  requireUserId(userId);
  const gameCollection: Collection<Game> = await games();
  const cursor = gameCollection
    .find(ownedFilter(userId, buildGameQuery(filters)))
    .sort(gameSortOrder);
  const foundGames = await (filters.limit
    ? cursor.limit(Math.min(Math.max(filters.limit, 1), 500))
    : cursor
  ).toArray();

  return foundGames.map(serializeGame);
};

const getDeckOverviewStats = async (userId: ObjectId): Promise<Record<string, DeckGameOverviewStats>> => {
  const gameCollection: Collection<Game> = await games();
  const groupedGames = await gameCollection.aggregate<{
    _id: ObjectId;
    gamesPlayed: number;
    wins: number;
  }>([
    { $match: ownedFilter(userId, { deckId: { $exists: true, $ne: null } }) },
    {
      $group: {
        _id: "$deckId",
        gamesPlayed: { $sum: 1 },
        wins: {
          $sum: {
            $cond: [{ $eq: ["$result", "win"] }, 1, 0],
          },
        },
      },
    },
  ]).toArray();

  return Object.fromEntries(groupedGames.map(stats => [
    stats._id.toString(),
    {
      gamesPlayed: stats.gamesPlayed,
      winPercent: stats.gamesPlayed > 0 ? (stats.wins / stats.gamesPlayed) * 100 : null,
    },
  ]));
};

const addGame = async (userId: ObjectId, input: GameCreateInput): Promise<string> => {
  requireUserId(userId);
  const date = verifyDateInput(input.date);
  const format = validation.verifyStr(input.format, "format");
  const result = verifyGameResult(input.result);
  const numPlayers = validation.verifyInteger(Number(input.numPlayers), "numPlayers");
  if (numPlayers < 1) throw new Error("numPlayers must be at least 1");

  const rawTurnNumber = input.turnNumber;
  let turnNumber: number | null = null;
  if (rawTurnNumber !== undefined && rawTurnNumber !== null && rawTurnNumber !== "") {
    turnNumber = validation.verifyInteger(Number(rawTurnNumber), "turnNumber");
    if (turnNumber < 1) throw new Error("turnNumber must be at least 1");
  }

  const rawTurnsPlayed = input.turnsPlayed;
  let turnsPlayed: number | null = null;
  if (rawTurnsPlayed !== undefined && rawTurnsPlayed !== null && rawTurnsPlayed !== "") {
    turnsPlayed = validation.verifyInteger(Number(rawTurnsPlayed), "turnsPlayed");
    if (turnsPlayed < 1) throw new Error("turnsPlayed must be at least 1");
  }

  const deckName = validation.verifyStr(input.deckName, "deckName");
  const notes = typeof input.notes === "string" ? input.notes : "";
  const now = new Date();
  const newGame: Game = {
    userId,
    date,
    format,
    result,
    numPlayers,
    turnNumber,
    turnsPlayed,
    deckName,
    notes,
    createdAt: now,
    updatedAt: now,
  };

  if (input.deckId) {
    newGame.deckId = validation.verifyMongoId(input.deckId);
    const deckCollection = await decks();
    const deck = await deckCollection.findOne(ownedFilter(userId, { _id: newGame.deckId }));
    if (!deck) throw new Error("Deck not found");
    newGame.deckName = deck.name;
    newGame.deckLink = deck.link;
  }

  if (input.deckLink) {
    newGame.deckLink = validation.verifyStr(input.deckLink, "deckLink");
  }

  const gameCollection: Collection<Game> = await games();
  const { acknowledged, insertedId } = await gameCollection.insertOne({ ...newGame, userId: requireUserId(userId) });
  if (!acknowledged) throw new Error("Database error");

  return insertedId.toString();
};

const updateGame = async (userId: ObjectId, gameId: string, input: GameCreateInput): Promise<void> => {
  const _id: ObjectId = validation.verifyMongoId(gameId);
  const date = verifyDateInput(input.date);
  const format = validation.verifyStr(input.format, "format");
  const result = verifyGameResult(input.result);
  const numPlayers = validation.verifyInteger(Number(input.numPlayers), "numPlayers");
  if (numPlayers < 1) throw new Error("numPlayers must be at least 1");

  const rawTurnNumber = input.turnNumber;
  let turnNumber: number | null = null;
  if (rawTurnNumber !== undefined && rawTurnNumber !== null && rawTurnNumber !== "") {
    turnNumber = validation.verifyInteger(Number(rawTurnNumber), "turnNumber");
    if (turnNumber < 1) throw new Error("turnNumber must be at least 1");
  }

  const rawTurnsPlayed = input.turnsPlayed;
  let turnsPlayed: number | null = null;
  if (rawTurnsPlayed !== undefined && rawTurnsPlayed !== null && rawTurnsPlayed !== "") {
    turnsPlayed = validation.verifyInteger(Number(rawTurnsPlayed), "turnsPlayed");
    if (turnsPlayed < 1) throw new Error("turnsPlayed must be at least 1");
  }

  const deckName = validation.verifyStr(input.deckName, "deckName");
  const notes = typeof input.notes === "string" ? input.notes : "";

  const updateFields: Partial<Game> = {
    date,
    format,
    result,
    numPlayers,
    turnNumber,
    turnsPlayed,
    deckName,
    notes,
    updatedAt: new Date(),
  };

  if (input.deckId && input.deckId !== "") {
    updateFields.deckId = validation.verifyMongoId(input.deckId);
    const deck = await (await decks()).findOne(ownedFilter(userId, { _id: updateFields.deckId }));
    if (!deck) throw new Error("Deck not found");
  } else {
    updateFields.deckId = undefined;
  }

  if (input.deckLink && input.deckLink.trim() !== "") {
    updateFields.deckLink = validation.verifyStr(input.deckLink, "deckLink");
  } else {
    updateFields.deckLink = undefined;
  }

  const gameCollection: Collection<Game> = await games();
  const unsetFields: Record<string, string> = {};
  if (updateFields.deckId === undefined) unsetFields.deckId = "";
  if (updateFields.deckLink === undefined) unsetFields.deckLink = "";

  const updateOperation: Record<string, unknown> = {
    $set: {
      date,
      format,
      result,
      numPlayers,
      turnNumber,
      turnsPlayed,
      deckName,
      notes,
      updatedAt: updateFields.updatedAt,
      ...(updateFields.deckId !== undefined ? { deckId: updateFields.deckId } : {}),
      ...(updateFields.deckLink !== undefined ? { deckLink: updateFields.deckLink } : {}),
    },
  };

  if (Object.keys(unsetFields).length > 0) {
    updateOperation.$unset = unsetFields;
  }

  const updateResult = await gameCollection.updateOne(ownedFilter(userId, { _id }), updateOperation);
  if (updateResult.matchedCount === 0) throw new Error("Game not found");
};

const deleteGame = async (userId: ObjectId, gameId: string): Promise<void> => {
  requireUserId(userId);
  const _id: ObjectId = validation.verifyMongoId(gameId);
  const gameCollection: Collection<Game> = await games();
  const result = await gameCollection.deleteOne(ownedFilter(userId, { _id }));
  if (result.deletedCount === 0) throw new Error("Game not found");
};

const updateDeckSnapshot = async (
  userId: ObjectId,
  deckId: string,
  deckName: string,
  deckLink: string | null,
): Promise<void> => {
  requireUserId(userId);
  const deckObjectId = validation.verifyMongoId(deckId);
  deckName = validation.verifyStr(deckName, "deckName");
  if (deckLink) deckLink = validation.verifyStr(deckLink, "deckLink");

  const gameCollection: Collection<Game> = await games();
  await gameCollection.updateMany(
    ownedFilter(userId, { deckId: deckObjectId }),
    {
      $set: {
        deckName,
        updatedAt: new Date(),
        ...(deckLink ? { deckLink } : {}),
      },
      ...(deckLink ? {} : { $unset: { deckLink: "" } }),
    }
  );
};

function getGameStats(gameList: SerializedGame[]): GameStats {
  const total = gameList.length;
  const wins = gameList.filter(game => game.result === "win").length;
  const losses = gameList.filter(game => game.result === "loss").length;
  const ties = gameList.filter(game => game.result === "tie").length;
  const gamesWithTurn = gameList.filter(game => typeof game.turnNumber === "number");
  const averageTurn = gamesWithTurn.length
    ? gamesWithTurn.reduce((sum, game) => sum + Number(game.turnNumber ?? 0), 0) / gamesWithTurn.length
    : null;

  return {
    total,
    wins,
    losses,
    ties,
    winRate: total ? wins / total : 0,
    averageTurn,
  };
}

export default {
  getGames,
  getDeckOverviewStats,
  addGame,
  updateGame,
  deleteGame,
  updateDeckSnapshot,
  getGameStats,
};
