import assert from "node:assert/strict";
import test from "node:test";

import { matchCardListToProxyReport, parseCardList } from "./proxyScan";

test("parses quantities and combines duplicate card lines", () => {
  assert.deepEqual(parseCardList("2 Lightning Bolt\nForest\n1x Lightning Bolt"), [
    { name: "Forest", quantity: 1 },
    { name: "Lightning Bolt", quantity: 3 },
  ]);
});

test("returns only listed cards that have proxies, regardless of list quantity", () => {
  assert.deepEqual(
    matchCardListToProxyReport(
      [{ name: "Lightning Bolt", quantity: 4 }, { name: "Forest", quantity: 1 }],
      [{ card: { name: "LIGHTNING BOLT" }, totalProxies: 2, totalOwned: 1 },
        { card: { name: "Forest" }, totalProxies: 0, totalOwned: 3 },
        { card: { name: "Sol Ring" }, totalProxies: 1 }],
    ),
    [
      { name: "Lightning Bolt", quantity: 4, proxyQuantity: 2, ownedQuantity: 1 },
    ],
  );
});
