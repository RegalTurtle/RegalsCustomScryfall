import type { InventoryCard } from "@/types/card";
import { isEdh, validateBracket } from "@/utils/edhBracket";
import { ownedFilter, requireUserId } from "@/data/ownership";
import { bulkCards, coolCards, decks, tradeBinder } from "@/config/mongoCollections";
import gameData from "@/data/games";
import { Card, Deck, FoilOption } from "@/types";
import validation from "@/validation"
import { Collection, ObjectId } from "mongodb";

type DeckSection = "cards" | "sideboard" | "maybeboard" | "wishlist";

const addDeck = async (
  userId: ObjectId,
  name: string,
  link: string | null,
  owner: string,
  format: string,
  colorId: string | null,
  mainForColorIdentity: boolean = false,
  together: boolean = true,
  bracket?: number | null,
) => {
  requireUserId(userId);
  name = validation.verifyStr(name, `name`);
  owner = validation.verifyStr(owner, `owner`);
  format = validation.verifyStr(format, `format`);
  if (typeof mainForColorIdentity !== "boolean") throw new Error("mainForColorIdentity must be a boolean");
  if (typeof together !== "boolean") throw new Error("together must be a boolean");

  validateBracket(format, bracket);
  const newDeck: Deck = {
    ...(bracket != null && { bracket }),
    userId,
    owner,
    name,
    cards: [],
    changes: [],
    isPublic: false,
    lastUpdate: new Date(),
    notes: "",
    format,
    games: [],
    wins: 0,
    losses: 0,
    sideboard: [],
    maybeboard: [],
    wishlist: [],
    together,
    mainForColorIdentity,
  };

  if (link) {
    link = validation.verifyStr(link, `link`);
    newDeck.link = link;
  }
  if (colorId) {
    colorId = validation.verifyStr(colorId, `colorId`);
    newDeck.colorId = colorId;
  }

  const deckCollection = await decks();
  const { acknowledged, insertedId } = await deckCollection.insertOne({ ...newDeck, userId: requireUserId(userId) });
  if (!acknowledged) {
    throw new Error("Database error");
  }

  if (mainForColorIdentity) {
    await deckCollection.updateMany(
      ownedFilter(userId, {
        _id: { $ne: insertedId },
        format,
        ...(colorId ? { colorId } : { $or: [{ colorId: { $exists: false } }, { colorId: "" }] }),
      }),
      { $set: { mainForColorIdentity: false } }
    );
  }

  return insertedId;
}

const findDeckByMongoId = async (userId: ObjectId, deckId: string) => {
  requireUserId(userId);
  if (!ObjectId.isValid(deckId)) throw new Error(`deckId invalid`);
  const mongoId = ObjectId.createFromHexString(deckId);

  const deckCollection = await decks();
  const deck = await deckCollection.findOne(ownedFilter(userId, { _id: mongoId }));
  
  return deck;
}

const getAllDecks = async (userId: ObjectId) => {
  requireUserId(userId);
  const deckCollection: Collection<Deck> = await decks();
  const allDecks = await deckCollection.find(ownedFilter(userId, {})).toArray();

  return allDecks;
}

const getDeckOverviews = async (userId: ObjectId) => {
  const deckCollection: Collection<Deck> = await decks();

  return await deckCollection.find(ownedFilter(userId), {
    projection: {
      cards: 0,
      changes: 0,
      notes: 0,
      sideboard: 0,
      maybeboard: 0,
      wishlist: 0,
      games: 0,
    },
  }).toArray();
}

const updateDeckSettings = async (
  userId: ObjectId,
  deckId: string,
  name: string,
  link: string | null,
  owner: string,
  format: string,
  colorId: string | null,
  mainForColorIdentity: boolean,
  notes: string = "",
  together: boolean = true,
  isPublic?: boolean,
  publicOptions?: Deck["publicOptions"],
  bracket?: number | null,
) => {
  requireUserId(userId);
  if (!ObjectId.isValid(deckId)) throw new Error("deckId invalid");
  name = validation.verifyStr(name, "name");
  owner = validation.verifyStr(owner, "owner");
  format = validation.verifyStr(format, "format");
  if (typeof notes !== "string") throw new Error("notes must be a string");
  if (typeof mainForColorIdentity !== "boolean") throw new Error("mainForColorIdentity must be a boolean");
  if (typeof together !== "boolean") throw new Error("together must be a boolean");

  if (isPublic !== undefined && typeof isPublic !== "boolean") throw new Error("isPublic must be a boolean");

  if (publicOptions !== undefined && (!publicOptions ||
    [publicOptions.proxies, publicOptions.maybeboards, publicOptions.plannedSwaps, publicOptions.games]
      .some(value => typeof value !== "boolean"))) {
    throw new Error("Public deck options must be booleans");
  }

  validateBracket(format, bracket);
  const deckUpdate: Partial<Deck> = {
    ...(bracket != null && { bracket }),
    ...(publicOptions && { publicOptions: {
      proxies: publicOptions.proxies,
      maybeboards: publicOptions.maybeboards,
      plannedSwaps: publicOptions.plannedSwaps,
      games: publicOptions.games,
    } }),
    ...(isPublic !== undefined && { isPublic }),
    name,
    owner,
    format,
    notes,
    together,
    mainForColorIdentity,
    lastUpdate: new Date(),
  };

  if (link) deckUpdate.link = validation.verifyStr(link, "link");
  if (colorId) deckUpdate.colorId = validation.verifyStr(colorId, "colorId");

  const unsetFields: Record<string, ""> = {};
  if (!link) unsetFields.link = "";
  if (!colorId) unsetFields.colorId = "";
  if (bracket === null || !isEdh(format)) unsetFields.bracket = "";

  const deckCollection: Collection<Deck> = await decks();
  const result = await deckCollection.updateOne(
    ownedFilter(userId, { _id: new ObjectId(deckId) }),
    {
      $set: deckUpdate,
      ...(Object.keys(unsetFields).length > 0 ? { $unset: unsetFields } : {}),
    }
  );

  if (result.matchedCount === 0) throw new Error("Deck not found");

  await gameData.updateDeckSnapshot(userId, deckId, name, link);

  if (mainForColorIdentity) {
    await deckCollection.updateMany(
      ownedFilter(userId, {
        _id: { $ne: new ObjectId(deckId) },
        format,
        ...(colorId ? { colorId } : { $or: [{ colorId: { $exists: false } }, { colorId: "" }] }),
      }),
      { $set: { mainForColorIdentity: false } }
    );
  }
}

const setTags = async (
  userId: ObjectId,
  deckId: string,
  set: string,
  cn: string,
  updatedTags: string[],
  deckSection: DeckSection = "cards"
) => {
  requireUserId(userId);
  if (!ObjectId.isValid(deckId)) throw new Error("deckId invalid");

  const deckCollection: Collection<Deck> = await decks();

  const result = await deckCollection.updateOne(
    ownedFilter(userId, { _id: new ObjectId(deckId) }),
    {
      $set: {
        [`${deckSection}.$[elem].tag`]: updatedTags,
        lastUpdate: new Date(),
      },
    },
    {
      arrayFilters: [{ "elem.set": set, "elem.cn": cn }],
    }
  );
  if (result.matchedCount === 0) throw new Error("Deck not found");
};

export const replaceCards = async (
  userId: ObjectId,
  deckId: string,
  cards: Card[]
) => {
  requireUserId(userId);
  if (!ObjectId.isValid(deckId)) throw new Error("deckId invalid");
  if (!Array.isArray(cards)) throw new Error("cards must be an array");

  const deckCollection: Collection<Deck> = await decks();
  const result = await deckCollection.updateOne(
    ownedFilter(userId, { _id: new ObjectId(deckId) }),
    {
      $set: {
        cards: cards.map(card => ({
          ...card,
          updatedAt: new Date(),
        })),
        lastUpdate: new Date(),
      },
    }
  );

  if (result.matchedCount === 0) throw new Error("Deck not found");
};

const moveCardCopies = async (
  userId: ObjectId,
  deckId: string,
  sourceSection: DeckSection,
  targetSection: DeckSection,
  set: string,
  cn: string,
  foil: Card["foil"],
  proxy: boolean,
  quant: number,
) => {
  requireUserId(userId);
  if (!ObjectId.isValid(deckId)) throw new Error("deckId invalid");
  if (!["cards", "sideboard", "maybeboard", "wishlist"].includes(sourceSection)) throw new Error("sourceSection invalid");
  if (!["cards", "sideboard", "maybeboard", "wishlist"].includes(targetSection)) throw new Error("targetSection invalid");
  if (sourceSection === targetSection) throw new Error("Sections must be different");
  set = validation.verifyStr(set, "set");
  cn = validation.verifyStr(cn, "cn");
  foil = validation.verifyFoilType(foil);
  proxy = validation.verifyBool(proxy, "proxy");
  quant = validation.verifyInteger(quant, "quant");
  if (quant < 1) throw new Error("quant must be at least 1");

  const deckCollection: Collection<Deck> = await decks();
  const deck = await deckCollection.findOne(ownedFilter(userId, { _id: new ObjectId(deckId) }));
  if (!deck) throw new Error("Deck not found");

  const sourceCards = deck[sourceSection] ?? [];
  const targetCards = deck[targetSection] ?? [];
  const sourceIndex = sourceCards.findIndex(card => (
    card.set === set &&
    card.cn === cn &&
    card.foil === foil &&
    card.proxy === proxy
  ));

  if (sourceIndex === -1) throw new Error("Card not found in source section");

  const sourceCard = sourceCards[sourceIndex];
  if (sourceCard.quant < quant) throw new Error("Not enough copies to move");

  const movedCard: Card = {
    ...sourceCard,
    quant,
    updatedAt: new Date(),
  };
  delete movedCard._id;

  const remainingSourceQuant = sourceCard.quant - quant;
  if (remainingSourceQuant < 1) {
    sourceCards.splice(sourceIndex, 1);
  } else {
    sourceCards[sourceIndex] = {
      ...sourceCard,
      quant: remainingSourceQuant,
      updatedAt: new Date(),
    };
  }

  const targetIndex = targetCards.findIndex(card => (
    card.set === movedCard.set &&
    card.cn === movedCard.cn &&
    card.foil === movedCard.foil &&
    card.proxy === movedCard.proxy
  ));

  if (targetIndex >= 0) {
    targetCards[targetIndex] = {
      ...targetCards[targetIndex],
      quant: targetCards[targetIndex].quant + quant,
      tag: Array.from(new Set([
        ...(targetCards[targetIndex].tag ?? []),
        ...(movedCard.tag ?? []),
      ])),
      updatedAt: new Date(),
    };
  } else {
    targetCards.push(movedCard);
  }

  await deckCollection.updateOne(
    ownedFilter(userId, { _id: new ObjectId(deckId) }),
    {
      $set: {
        [sourceSection]: sourceCards,
        [targetSection]: targetCards,
        lastUpdate: new Date(),
      },
    }
  );
};

const makeCardProxy = async (
  userId: ObjectId,
  deckId: string,
  deckSection: DeckSection,
  set: string,
  cn: string,
  foil: Card["foil"],
) => {
  if (!ObjectId.isValid(deckId)) throw new Error("deckId invalid");
  if (!["cards", "sideboard", "maybeboard", "wishlist"].includes(deckSection)) throw new Error("deckSection invalid");
  set = validation.verifyStr(set, "set");
  cn = validation.verifyStr(cn, "cn");
  foil = validation.verifyFoilType(foil);

  const deckCollection: Collection<Deck> = await decks();
  const deck = await deckCollection.findOne(ownedFilter(userId, { _id: new ObjectId(deckId) }));
  if (!deck) throw new Error("Deck not found");

  const deckCards = deck[deckSection] ?? [];
  const sourceIndex = deckCards.findIndex(card => (
    card.set === set &&
    card.cn === cn &&
    card.foil === foil &&
    !card.proxy
  ));

  if (sourceIndex === -1) throw new Error("Card not found in deck");

  const sourceCard = deckCards[sourceIndex];
  const proxyCard: Card = {
    ...sourceCard,
    proxy: true,
    updatedAt: new Date(),
  };
  delete proxyCard._id;

  deckCards.splice(sourceIndex, 1);

  const existingProxyIndex = deckCards.findIndex(card => (
    card.set === proxyCard.set &&
    card.cn === proxyCard.cn &&
    card.foil === proxyCard.foil &&
    card.proxy
  ));

  if (existingProxyIndex >= 0) {
    deckCards[existingProxyIndex] = {
      ...deckCards[existingProxyIndex],
      quant: deckCards[existingProxyIndex].quant + proxyCard.quant,
      tag: Array.from(new Set([
        ...(deckCards[existingProxyIndex].tag ?? []),
        ...(proxyCard.tag ?? []),
      ])),
      updatedAt: new Date(),
    };
  } else {
    deckCards.splice(sourceIndex, 0, proxyCard);
  }

  await deckCollection.updateOne(
    ownedFilter(userId, { _id: new ObjectId(deckId) }),
    { $set: { [deckSection]: deckCards, lastUpdate: new Date() } }
  );
};

const setProxyImage = async (
  userId: ObjectId,
  deckId: string,
  deckSection: DeckSection,
  set: string,
  cn: string,
  foil: Card["foil"],
  image: string,
) => {
  if (!ObjectId.isValid(deckId)) throw new Error("deckId invalid");
  if (!["cards", "sideboard", "maybeboard", "wishlist"].includes(deckSection)) throw new Error("deckSection invalid");
  set = validation.verifyStr(set, "set");
  cn = validation.verifyStr(cn, "cn");
  foil = validation.verifyFoilType(foil);
  image = validation.verifyStr(image, "image");

  const deckCollection: Collection<Deck> = await decks();
  const deck = await deckCollection.findOne(ownedFilter(userId, { _id: new ObjectId(deckId) }));
  if (!deck) throw new Error("Deck not found");

  const deckCards = deck[deckSection] ?? [];
  const proxyCard = deckCards.find(card => (
    card.set === set &&
    card.cn === cn &&
    card.foil === foil &&
    card.proxy
  ));
  if (!proxyCard) throw new Error("Proxy card not found in deck");

  const result = await deckCollection.updateOne(
    ownedFilter(userId, { _id: new ObjectId(deckId) }),
    {
      $set: {
        [`${deckSection}.$[elem].image`]: image,
        [`${deckSection}.$[elem].updatedAt`]: new Date(),
        lastUpdate: new Date(),
      },
    },
    {
      arrayFilters: [{
        "elem.set": set,
        "elem.cn": cn,
        "elem.foil": foil,
        "elem.proxy": true,
      }],
    }
  );

  if (result.matchedCount === 0) throw new Error("Deck not found");
  if (result.modifiedCount === 0) throw new Error("Proxy card not found in deck");

  return proxyCard.image;
};

const replaceCardVersion = async (
  userId: ObjectId,
  deckId: string,
  originalSet: string,
  originalCn: string,
  replacementSet: string,
  replacementCn: string,
  replacementFoil: FoilOption = "nonfoil",
  deckSection: DeckSection = "cards",
  replacementImage?: string,
) => {
  if (!ObjectId.isValid(deckId)) throw new Error("deckId invalid");
  originalSet = validation.verifyStr(originalSet, "originalSet");
  originalCn = validation.verifyStr(originalCn, "originalCn");
  replacementSet = validation.verifyStr(replacementSet, "replacementSet");
  replacementCn = validation.verifyStr(replacementCn, "replacementCn");
  replacementFoil = validation.verifyFoilType(replacementFoil);
  if (replacementImage !== undefined) replacementImage = validation.verifyStr(replacementImage, "replacementImage");
  if (!["cards", "sideboard", "maybeboard", "wishlist"].includes(deckSection)) throw new Error("deckSection invalid");

  const deckCollection: Collection<Deck> = await decks();
  const deck = await deckCollection.findOne(ownedFilter(userId, { _id: new ObjectId(deckId) }));
  if (!deck) throw new Error("Deck not found");

  const deckCards = deck[deckSection] ?? [];
  const deckCardIndex = deckCards.findIndex(card => card.set === originalSet && card.cn === originalCn);
  if (deckCardIndex === -1) throw new Error("Card not found in deck");

  const deckCard = deckCards[deckCardIndex];
  const replacedImage = deckCard.image;

  const replacementCard: Card = {
    ...deckCard,
    set: replacementSet,
    cn: replacementCn,
    foil: replacementFoil,
    proxy: false,
    image: replacementImage ?? deckCard.image,
    tag: (deckCard.tag ?? []).filter(tag => tag.toLowerCase() !== "proxy"),
    updatedAt: new Date(),
  };
  delete replacementCard._id;

  deckCards.splice(deckCardIndex, 1);

  const existingIndex = deckCards.findIndex(card => (
    card.set === replacementCard.set &&
    card.cn === replacementCard.cn &&
    card.foil === replacementCard.foil &&
    !card.proxy
  ));

  if (existingIndex >= 0) {
    deckCards[existingIndex].quant += replacementCard.quant;
    deckCards[existingIndex].tag = Array.from(new Set([
      ...(deckCards[existingIndex].tag ?? []),
      ...(replacementCard.tag ?? []),
    ]));
    deckCards[existingIndex].updatedAt = new Date();
  } else {
    deckCards.splice(deckCardIndex, 0, replacementCard);
  }

  await deckCollection.updateOne(
    ownedFilter(userId, { _id: new ObjectId(deckId) }),
    { $set: { [deckSection]: deckCards, lastUpdate: new Date() } }
  );

  return replacedImage;
};

const replaceProxyWithOwnedCard = async (
  userId: ObjectId,
  deckId: string,
  originalSet: string,
  originalCn: string,
  collection: "bulk" | "cool-cards" | "trade-binder",
  collectionCardId: string,
  returnCollection?: "bulk" | "cool-cards" | "none",
  deckSection: DeckSection = "cards",
) => {
  requireUserId(userId);
  if (!ObjectId.isValid(deckId)) throw new Error("deckId invalid");
  originalSet = validation.verifyStr(originalSet, "originalSet");
  originalCn = validation.verifyStr(originalCn, "originalCn");
  if (collection !== "bulk" && collection !== "cool-cards" && collection !== "trade-binder") throw new Error("collection invalid");
  if (returnCollection && returnCollection !== "bulk" && returnCollection !== "cool-cards" && returnCollection !== "none") throw new Error("returnCollection invalid");
  if (!["cards", "sideboard", "maybeboard", "wishlist"].includes(deckSection)) throw new Error("deckSection invalid");
  const ownedCardId = validation.verifyMongoId(collectionCardId);

  const deckCollection: Collection<Deck> = await decks();
  const ownedCollection: Collection<InventoryCard> = collection === "bulk"
    ? await bulkCards()
    : collection === "cool-cards"
      ? await coolCards()
      : await tradeBinder();
  const returnedCollection: Collection<InventoryCard> | null = returnCollection === "none"
    ? null
    : (returnCollection ?? collection) === "bulk" ? await bulkCards() : await coolCards();

  const deck = await deckCollection.findOne(ownedFilter(userId, { _id: new ObjectId(deckId) }));
  if (!deck) throw new Error("Deck not found");
  const deckCards = deck[deckSection] ?? [];

  const deckCardIndex = deckCards.findIndex(card => card.set === originalSet && card.cn === originalCn);
  if (deckCardIndex === -1) throw new Error("Card not found in deck");

  const deckCard = deckCards[deckCardIndex];
  const replacedImage = deckCard.image;
  const ownedCard = await ownedCollection.findOne(ownedFilter(userId, { _id: ownedCardId }));
  if (!ownedCard) throw new Error("Owned card not found");
  if (ownedCard.name !== deckCard.name) throw new Error("Owned card does not match deck card");
  if (ownedCard.quant < deckCard.quant) throw new Error("Not enough owned copies");

  const replacementCard: Card = {
    ...ownedCard,
    quant: deckCard.quant,
    proxy: false,
    tag: (deckCard.tag ?? []).filter(tag => tag.toLowerCase() !== "proxy"),
    updatedAt: new Date(),
  };
  delete replacementCard._id;

  deckCards.splice(deckCardIndex, 1);

  const existingIndex = deckCards.findIndex(card => (
    card.set === replacementCard.set &&
    card.cn === replacementCard.cn &&
    card.foil === replacementCard.foil &&
    !card.proxy
  ));

  if (existingIndex >= 0) {
    deckCards[existingIndex].quant += replacementCard.quant;
    deckCards[existingIndex].tag = Array.from(new Set([
      ...(deckCards[existingIndex].tag ?? []),
      ...(replacementCard.tag ?? []),
    ]));
    deckCards[existingIndex].updatedAt = new Date();
  } else {
    deckCards.splice(deckCardIndex, 0, replacementCard);
  }

  const remainingOwnedQuant = ownedCard.quant - deckCard.quant;
  if (remainingOwnedQuant < 1) {
    await ownedCollection.deleteOne(ownedFilter(userId, { _id: ownedCardId }));
  } else {
    await ownedCollection.updateOne(
      ownedFilter(userId, { _id: ownedCardId }),
      { $set: { quant: remainingOwnedQuant, updatedAt: new Date() } }
    );
  }

  if (!deckCard.proxy && returnedCollection) {
    const returnedCard: Card = {
      ...deckCard,
      updatedAt: new Date(),
    };
    delete returnedCard._id;
    delete returnedCard.tag;

    const existingReturnedCard = await returnedCollection.findOne(ownedFilter(userId, {
      set: returnedCard.set,
      cn: returnedCard.cn,
      foil: returnedCard.foil,
      proxy: returnedCard.proxy,
    }));

    if (existingReturnedCard) {
      await returnedCollection.updateOne(
        ownedFilter(userId, { _id: existingReturnedCard._id }),
        {
          $set: {
            quant: existingReturnedCard.quant + returnedCard.quant,
            updatedAt: new Date(),
            image: returnedCard.image,
          },
        }
      );
    } else {
      await returnedCollection.insertOne({ ...returnedCard, userId: requireUserId(userId) });
    }
  }

  await deckCollection.updateOne(
    ownedFilter(userId, { _id: new ObjectId(deckId) }),
    { $set: { [deckSection]: deckCards, lastUpdate: new Date() } }
  );

  return replacedImage;
};

const mergeTags = (...tagGroups: Array<string[] | undefined>): string[] => Array.from(new Set(tagGroups.flatMap(tags => tags ?? [])));

const cardIdentityMatches = (left: Card, right: Card): boolean => (
  left.name === right.name &&
  left.set === right.set &&
  left.cn === right.cn &&
  left.foil === right.foil &&
  left.proxy === right.proxy
);

const applyPlannedChange = async (
  userId: ObjectId,
  deckId: string,
  changeIndex: number,
  targetSection: "cards" | "sideboard" | "maybeboard" | "wishlist" = "maybeboard",
) => {
  if (!ObjectId.isValid(deckId)) throw new Error("deckId invalid");
  changeIndex = validation.verifyInteger(changeIndex, "changeIndex");
  if (changeIndex < 0) throw new Error("changeIndex must be at least 0");
  if (!["cards", "sideboard", "maybeboard", "wishlist"].includes(targetSection)) throw new Error("targetSection invalid");

  const deckCollection: Collection<Deck> = await decks();
  const deck = await deckCollection.findOne(ownedFilter(userId, { _id: new ObjectId(deckId) }));
  if (!deck) throw new Error("Deck not found");

  if (changeIndex >= deck.changes.length) throw new Error("Planned change not found");

  const change = deck.changes[changeIndex];
  if (!change.cardOut || !change.cardIn) throw new Error("Planned change is missing card data");

  const mainCards = deck.cards ?? [];
  const outIndex = mainCards.findIndex(card => card.name === change.cardOut);
  if (outIndex === -1) throw new Error(`${change.cardOut} is not in the mainboard`);

  const cardOut = mainCards[outIndex];
  const removedCard: Card = {
    ...cardOut,
    quant: 1,
    tag: cardOut.tag ? [...cardOut.tag] : undefined,
    updatedAt: new Date(),
  };

  if (cardOut.quant <= 1) {
    mainCards.splice(outIndex, 1);
  } else {
    mainCards[outIndex] = {
      ...cardOut,
      quant: cardOut.quant - 1,
      updatedAt: new Date(),
    };
  }

  const destinationCards = deck[targetSection] ?? [];
  const targetIndex = destinationCards.findIndex(card => cardIdentityMatches(card, removedCard));
  if (targetIndex >= 0) {
    destinationCards[targetIndex] = {
      ...destinationCards[targetIndex],
      quant: destinationCards[targetIndex].quant + 1,
      tag: mergeTags(destinationCards[targetIndex].tag, removedCard.tag),
      updatedAt: new Date(),
    };
  } else {
    destinationCards.push({ ...removedCard, tag: removedCard.tag ? [...removedCard.tag] : undefined });
  }
  deck[targetSection] = destinationCards;

  const swapSources: Array<{ section: "sideboard" | "maybeboard" | "wishlist"; cards: Card[] }> = [
    { section: "maybeboard", cards: deck.maybeboard ?? [] },
    { section: "wishlist", cards: deck.wishlist ?? [] },
    { section: "sideboard", cards: deck.sideboard ?? [] },
  ];

  let incomingChoice: { section: "sideboard" | "maybeboard" | "wishlist"; cards: Card[]; index: number } | null = null;
  for (const option of swapSources) {
    const index = option.cards.findIndex(card => card.name === change.cardIn);
    if (index !== -1) {
      incomingChoice = { ...option, index };
      break;
    }
  }

  if (!incomingChoice) throw new Error(`${change.cardIn} was not found in the maybeboard, wishlist, or sideboard`);

  const incomingCard = incomingChoice.cards[incomingChoice.index];
  const incomingCopy: Card = {
    ...incomingCard,
    quant: 1,
    tag: incomingCard.tag ? [...incomingCard.tag] : undefined,
    updatedAt: new Date(),
  };

  if (incomingCard.quant <= 1) {
    incomingChoice.cards.splice(incomingChoice.index, 1);
  } else {
    incomingChoice.cards[incomingChoice.index] = {
      ...incomingCard,
      quant: incomingCard.quant - 1,
      updatedAt: new Date(),
    };
  }

  if (incomingChoice.section === "maybeboard") {
    deck.maybeboard = incomingChoice.cards;
  } else if (incomingChoice.section === "wishlist") {
    deck.wishlist = incomingChoice.cards;
  } else {
    deck.sideboard = incomingChoice.cards;
  }

  const mainIndex = mainCards.findIndex(card => cardIdentityMatches(card, incomingCopy));
  if (mainIndex >= 0) {
    mainCards[mainIndex] = {
      ...mainCards[mainIndex],
      quant: mainCards[mainIndex].quant + 1,
      tag: mergeTags(mainCards[mainIndex].tag, incomingCopy.tag),
      updatedAt: new Date(),
    };
  } else {
    mainCards.push({ ...incomingCopy, tag: incomingCopy.tag ? [...incomingCopy.tag] : undefined });
  }

  deck.cards = mainCards;
  deck.changes.splice(changeIndex, 1);

  await deckCollection.updateOne(
    ownedFilter(userId, { _id: new ObjectId(deckId) }),
    {
      $set: {
        cards: deck.cards,
        sideboard: deck.sideboard ?? [],
        maybeboard: deck.maybeboard ?? [],
        wishlist: deck.wishlist ?? [],
        changes: deck.changes,
        lastUpdate: new Date(),
      },
    }
  );
};

const addPlannedChange = async (
  userId: ObjectId,
  deckId: string,
  cardOut: string,
  cardIn: string,
) => {
  requireUserId(userId);
  if (!ObjectId.isValid(deckId)) throw new Error("deckId invalid");
  cardOut = validation.verifyStr(cardOut, "cardOut");
  cardIn = validation.verifyStr(cardIn, "cardIn");

  const deckCollection: Collection<Deck> = await decks();
  const result = await deckCollection.updateOne(
    ownedFilter(userId, { _id: new ObjectId(deckId) }),
    {
      $push: {
        changes: {
          date: new Date(),
          cardOut,
          cardIn,
        },
      },
      $set: {
        lastUpdate: new Date(),
      },
    }
  );

  if (result.matchedCount === 0) throw new Error("Deck not found");
}

const removePlannedChange = async (
  userId: ObjectId,
  deckId: string,
  changeIndex: number,
) => {
  requireUserId(userId);
  if (!ObjectId.isValid(deckId)) throw new Error("deckId invalid");
  changeIndex = validation.verifyInteger(changeIndex, "changeIndex");
  if (changeIndex < 0) throw new Error("changeIndex must be at least 0");

  const deckCollection: Collection<Deck> = await decks();
  const deck = await deckCollection.findOne(ownedFilter(userId, { _id: new ObjectId(deckId) }));
  if (!deck) throw new Error("Deck not found");
  if (changeIndex >= deck.changes.length) throw new Error("Planned change not found");

  deck.changes.splice(changeIndex, 1);

  await deckCollection.updateOne(
    ownedFilter(userId, { _id: new ObjectId(deckId) }),
    {
      $set: {
        changes: deck.changes,
        lastUpdate: new Date(),
      },
    }
  );
}

const ownsDeck = async (userId: ObjectId, deckId: string) => {
  if (!ObjectId.isValid(deckId)) return false;
  const collection = await decks();
  return Boolean(await collection.findOne(
    ownedFilter(userId, { _id: new ObjectId(deckId) }),
    { projection: { _id: 1 } }
  ));
};

const findPublicDeck = async (deckId: string) => {
  if (!ObjectId.isValid(deckId)) return null;
  const collection = await decks();
  const deck = await collection.findOne(
    { _id: new ObjectId(deckId), isPublic: true },
    { projection: {
      userId: 1, name: 1, owner: 1, format: 1, bracket: 1, publicOptions: 1,
      cards: 1, sideboard: 1, maybeboard: 1, wishlist: 1, changes: 1,
    } }
  );
  if (!deck) return null;

  // Only these fields may cross the server/client boundary.
  const options = deck.publicOptions;
  const publicCard = (card: Card) => ({
    name: card.name, quant: card.quant, set: card.set, cn: card.cn,
    // A custom image URL can itself identify a proxy. Use the same fallback for all cards.
    image: options?.proxies === true || card.image?.startsWith("https://cards.scryfall.io/")
      ? card.image
      : `https://api.scryfall.com/cards/${encodeURIComponent(card.set)}/${encodeURIComponent(card.cn)}?format=image`,
    tag: card.tag, type: card.type, cmc: card.cmc,
    color: card.color, color_identity: card.color_identity, oracle: card.oracle, foil: card.foil,
    ...(options?.proxies === true && { proxy: card.proxy }),
  });
  const games = options?.games === true
    ? await gameData.getGames(deck.userId, { deckId })
    : undefined;

  return {
    name: deck.name, owner: deck.owner, format: deck.format,
    ...(deck.bracket != null && { bracket: deck.bracket }),
    cards: deck.cards.map(publicCard),
    sideboard: (deck.sideboard ?? []).map(publicCard),
    ...(options?.maybeboards === true && {
      maybeboard: (deck.maybeboard ?? []).map(publicCard),
      wishlist: (deck.wishlist ?? []).map(publicCard),
    }),
    ...(options?.plannedSwaps === true && {
      changes: (deck.changes ?? []).map(({ cardIn, cardOut }) => ({ cardIn, cardOut })),
    }),
    ...(games && {
      games: games.map(({ date, format, result, numPlayers, turnNumber }) =>
        ({ date, format, result, numPlayers, turnNumber })),
      stats: gameData.getGameStats(games),
    }),
  };
};

export default {
  ownsDeck,
  findPublicDeck,
  addDeck,
  findDeckByMongoId,
  getAllDecks,
  getDeckOverviews,
  updateDeckSettings,
  setTags,
  moveCardCopies,
  addPlannedChange,
  applyPlannedChange,
  removePlannedChange,
  replaceCards,
  makeCardProxy,
  setProxyImage,
  replaceCardVersion,
  replaceProxyWithOwnedCard,
};
