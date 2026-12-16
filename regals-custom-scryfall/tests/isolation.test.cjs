const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const { MongoClient, ObjectId } = require('mongodb');
const { MongoMemoryServer } = require('mongodb-memory-server');

// Run the actual data functions and handlers with a test session and no Next.js
// request cache. All database operations run against real MongoDB.
const src = path.resolve(__dirname, '../src');
const resolve = Module._resolveFilename;
Module._resolveFilename = function(name, ...rest) {
  return resolve.call(this, name.startsWith('@/') ? path.join(src, name.slice(2)) : name, ...rest);
};
require.extensions['.ts'] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }, fileName: file,
}).outputText, file);
let session = null;
const load = Module._load;
Module._load = function(name, ...rest) {
  if (name === 'next-auth') return { getServerSession: async () => session };
  if (name === 'next/cache') return { revalidatePath: () => {} };
  return load.call(this, name, ...rest);
};

let server, client, db, cards, decks, games, migration;
const a = new ObjectId(), b = new ObjectId();
const baseCard = { name: 'Test Card', quant: 3, set: 'tst', cn: '1', foil: 'nonfoil', proxy: false,
  updatedAt: new Date(), image: 'https://example.com/card.jpg', oracle: '', color: '', color_identity: '', type: 'Artifact', cmc: 1 };
const gameInput = { date: '2026-11-12', format: 'Commander', result: 'win', numPlayers: 4, deckName: 'Snapshot', turnNumber: 5 };
const route = relative => require(path.join(src, 'app/api', relative, 'route.ts'));
const request = (url = '/', body) => { const r = new Request(`http://localhost${url}`, body ? { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}); r.nextUrl = new URL(r.url); return r; };
const params = value => ({ params: Promise.resolve(value) });
async function addCard(userId, collection = 'bulk', overrides = {}) {
  const c = { ...baseCard, ...overrides };
  await cards.addCard(userId, collection, c.name, c.quant, c.set, c.cn, c.foil, c.proxy, c.image, c.oracle, c.color, c.color_identity, c.type, c.cmc);
  const name = { bulk: 'bulk_cards', 'cool-cards': 'cool_cards', 'trade-binder': 'trade_binder', watchlist: 'card_watchlist' }[collection];
  return db.collection(name).findOne({ userId, set: c.set, cn: c.cn, foil: c.foil, proxy: c.proxy });
}
async function addDeck(userId, name = 'Test Deck', proxy = true) {
  const id = await decks.addDeck(userId, name, null, 'Descriptive attribution', 'Commander', null);
  await decks.replaceCards(userId, id.toString(), [{ ...baseCard, quant: 1, proxy }]);
  return id;
}
async function snapshot() {
  const result = {};
  for (const name of migration.personalCollections) result[name] = await db.collection(name).find({}).sort({ _id: 1 }).toArray();
  return JSON.stringify(result);
}

before(async () => {
  // No configured application database URL is ever used by this test suite.
  server = await MongoMemoryServer.create({ binary: { version: '7.0.24' }, instance: { dbName: 'isolation_test' } });
  process.env.MONGO_URL = server.getUri();
  process.env.MONGODB_URI = process.env.MONGO_URL;
  process.env.DATABASE_NAME = 'isolation_test';
  client = await MongoClient.connect(process.env.MONGO_URL);
  db = client.db(process.env.DATABASE_NAME);
  cards = require('@/data/cards').default;
  decks = require('@/data/decks').default;
  games = require('@/data/games').default;
  migration = await import('../scripts/migrate-ownership.mjs');
  await db.collection('users').insertMany([{ _id: a, username: 'a' }, { _id: b, username: 'b' }]);
});
after(async () => {
  if (server) { await require('@/config/mongoConnections').closeConnection().catch(() => {}); await client?.close(); await server.stop(); }
});

test('two users independently own equivalent inventory, watchlists, decks and games', async () => {
  for (const c of ['bulk', 'cool-cards', 'trade-binder', 'watchlist']) {
    const ca = await addCard(a, c), cb = await addCard(b, c);
    assert.notEqual(String(ca._id), String(cb._id));
    assert.equal((await cards.getPageOfCards(a, 1, c)).length, 1);
    assert.equal((await cards.getPageOfCards(b, 1, c)).length, 1);
  }
  const da = await addDeck(a, 'A'), dbId = await addDeck(b, 'B');
  await games.addGame(a, { ...gameInput, deckId: String(da) });
  await games.addGame(b, { ...gameInput, deckId: String(dbId), result: 'loss' });
  assert.equal((await decks.getAllDecks(a)).length, 1);
  assert.equal(await decks.findDeckByMongoId(a, String(dbId)), null);
  const bg = await db.collection('games').findOne({ userId: b });
  await assert.rejects(games.deleteGame(a, String(bg._id)), /not found/);
  assert.equal(games.getGameStats(await games.getGames(a)).winRate, 1);
  assert.equal(games.getGameStats(await games.getGames(b)).winRate, 0);
  assert.equal((await cards.getOwnedVersionsByName(a, baseCard.name)).length, 3);
  const ca = await db.collection('bulk_cards').findOne({ userId: a });
  const cb = await db.collection('bulk_cards').findOne({ userId: b });
  assert.equal((await cards.getCardBySetCn(a, 'tst', '1', 'nonfoil'))._id.toString(), ca._id.toString());
  await assert.rejects(cards.getCardByMongoId(a, String(cb._id)), /not found/);
});

test('foreign IDs fail before any writes, including transfers, replacements and game links', async () => {
  const da = await db.collection('decks').findOne({ userId: a });
  const dbId = await db.collection('decks').findOne({ userId: b });
  const cb = await db.collection('bulk_cards').findOne({ userId: b });
  const ca = await db.collection('bulk_cards').findOne({ userId: a });
  const before = await snapshot();
  await assert.rejects(cards.removeCard(a, 'bulk', String(cb._id), 1), /not found/);
  await assert.rejects(cards.changeCardFoil(a, 'bulk', String(cb._id), 1, 'foil'), /not found/);
  await assert.rejects(cards.transferCard(a, 'bulk', 'cool-cards', String(cb._id), 1), /not found/);
  await assert.rejects(decks.replaceCards(a, String(dbId._id), []), /not found/);
  await assert.rejects(decks.updateDeckSettings(a, String(dbId._id), 'Hijacked', null, 'a', 'Commander', null, false), /not found/);
  await assert.rejects(decks.setTags(a, String(dbId._id), 'tst', '1', ['X']), /not found/);
  await assert.rejects(decks.addPlannedChange(a, String(dbId._id), 'Out', 'In'), /not found/);
  await assert.rejects(decks.removePlannedChange(a, String(dbId._id), 0), /not found/);
  await assert.rejects(decks.moveCardCopies(a, String(dbId._id), 'cards', 'sideboard', 'tst', '1', 'nonfoil', true, 1), /not found/);
  await assert.rejects(decks.replaceProxyWithOwnedCard(a, String(da._id), 'tst', '1', 'bulk', String(cb._id)), /not found/);
  await assert.rejects(decks.replaceProxyWithOwnedCard(a, String(dbId._id), 'tst', '1', 'bulk', String(ca._id)), /not found/);
  await assert.rejects(addCard(a, `decks+${dbId._id}`), /collection_type|collectionType|not found/);
  await assert.rejects(games.addGame(a, { ...gameInput, deckId: String(dbId._id) }), /not found/);
  assert.equal(await snapshot(), before);
});

test('direct-query routes, reports, searches, pagination and statistics are scoped', async () => {
  session = { user: { id: String(a), permissionLevel: 'owner' } };
  const search = route('collection/[collection_type]/search/[search_terms]');
  const response = await search.GET(request(), params({ collection_type: 'bulk', search_terms: 'Test' }));
  const results = await response.json();
  assert.equal(results.length, 1);
  assert.ok(results.every(c => c.userId === String(a)));
  const decksResponse = await route('decks/all_decks').GET();
  assert.ok((await decksResponse.json()).allDecks.every(d => d.userId === String(a)));
  const usage = await route('collection/card_deck_usage').GET(request('/?name=Test%20Card'));
  assert.deepEqual((await usage.json()).usages.map(d => d.deckName), ['A']);
  const report = await route('decks/proxy_report').GET(request());
  const items = (await report.json()).proxyReport;
  assert.equal(items.length, 1);
  assert.equal(items[0].totalOwned, 9);
  assert.equal(items[0].totalProxies, 1);
  assert.deepEqual(items[0].decks.map(d => d.deckName), ['A']);
  const stats = await route('games').GET(request());
  assert.equal((await stats.json()).stats.winRate, 1);
  const count = await route('collection/stats/total_card_count').GET(request());
  assert.equal((await count.json()).count, await cards.countAllCards(a));
  const foreign = await db.collection('decks').findOne({ userId: b });
  const denied = await route('decks/[deck_id]/owned_versions').GET(request('/?name=Test'), params({ deck_id: String(foreign._id) }));
  assert.equal(denied.status, 404);
});

test('every personal API handler rejects unauthenticated and legacy sessions before using input', async () => {
  function files(dir) { return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(path.join(dir,e.name)) : [path.join(dir,e.name)]); }
  const handlers = files(path.join(src, 'app/api')).filter(f => f.endsWith('route.ts') && !f.includes(`${path.sep}auth${path.sep}`) && !f.includes(`${path.sep}custom${path.sep}`));
  for (const value of [null, { user: { username: 'a', permissionLevel: 'owner' } }]) {
    session = value;
    for (const file of handlers) {
      for (const [method, handler] of Object.entries(require(file))) {
        if (!['GET', 'POST', 'DELETE', 'PUT', 'PATCH'].includes(method)) continue;
        const response = await handler(request(), params({}));
        assert.equal(response.status, 401, `${method} ${file}`);
      }
    }
  }
  await assert.rejects(cards.getPageOfCards(undefined, 1, 'bulk'), /Authenticated/);
});

test('credential verification and JWT/session use the database ID and reject username-only tokens', async () => {
  const bcrypt = require('bcryptjs');
  const id = new ObjectId();
  const password = 'TestPassword123!';
  await db.collection('users').insertOne({ _id: id, username: 'authuser', password: await bcrypt.hash(password, 4), firstName: 'Test', lastName: 'User', permissionLevel: 'user' });
  const verified = await require('@/data/users').default.verifyUser('authuser', password);
  assert.deepEqual(verified, { id: String(id), username: 'authuser', permissionLevel: 'user' });
  const { authOptions } = require('@/auth-options');
  const token = await authOptions.callbacks.jwt({ token: {}, user: { id: verified.id, permissionLevel: 'user' } });
  assert.deepEqual(token, { userId: String(id), permissionLevel: 'user' });
  const result = await authOptions.callbacks.session({ session: { user: {} }, token });
  assert.equal(result.user.id, String(id));
  const legacy = await authOptions.callbacks.session({ session: { user: {} }, token: { sub: 'authuser', username: 'authuser' } });
  assert.equal(legacy.user.id, '');
});

test('account management checks the current owner role and preserves credentials on profile edits', async () => {
  const userData = require('@/data/users').default;
  const { saveAccount } = require('@/app/settings/actions');
  const ownerId = new ObjectId();
  await db.collection('users').insertOne({ _id: ownerId, username: 'admin-test', permissionLevel: 'owner' });
  const form = new FormData();
  for (const [key, value] of Object.entries({
    username: 'NewPlayer', password: 'PlayerPassword123!',
    permissionLevel: 'user',
  })) form.set(key, value);

  for (const unauthorized of [null, { user: { id: String(b), permissionLevel: 'owner' } }]) {
    session = unauthorized;
    assert.deepEqual(await saveAccount('', form), { error: 'Owner access is required.' });
  }

  session = { user: { id: String(ownerId), permissionLevel: 'user' } };
  const results = await Promise.all([saveAccount('', form), saveAccount('', form)]);
  assert.equal(results.filter(result => result.message === 'Account created.').length, 1);
  assert.equal(results.filter(result => /already exists/.test(result.error)).length, 1);

  const account = (await userData.listAccounts(ownerId)).find(account => account.username === 'newplayer');
  assert.deepEqual(account, { id: account.id, username: 'newplayer', email: '', permissionLevel: 'user' });
  assert.deepEqual(
    Object.keys(await db.collection('users').findOne({ _id: new ObjectId(account.id) })).sort(),
    ['_id', 'password', 'permissionLevel', 'username'],
  );

  form.set('username', 'RenamedPlayer');
  form.delete('password');
  form.set('email', 'invalid');
  assert.match((await saveAccount(account.id, form)).error, /Email/);
  form.set('email', 'player@example.com');
  assert.deepEqual(await saveAccount(String(ownerId), form), { error: 'Select another account to edit.' });
  assert.deepEqual(await saveAccount(account.id, form), { message: 'Account updated.' });
  assert.equal((await userData.verifyUser('renamedplayer', 'PlayerPassword123!')).id, account.id);
  assert.equal((await db.collection('users').findOne({ _id: new ObjectId(account.id) })).email, 'player@example.com');

  form.set('password', 'ResetPassword123!');
  form.set('email', '');
  assert.deepEqual(await saveAccount(account.id, form), { message: 'Account updated.' });
  assert.equal(Object.hasOwn(await db.collection('users').findOne({ _id: new ObjectId(account.id) }), 'email'), false);
  await assert.rejects(userData.verifyUser('renamedplayer', 'PlayerPassword123!'), /did not match/);
  assert.equal((await userData.verifyUser('renamedplayer', 'ResetPassword123!')).id, account.id);

  await db.collection('users').deleteMany({ _id: { $in: [ownerId, new ObjectId(account.id)] } });
});

test('renaming preserves the session ID and note ownership and updates linked attribution', async () => {
  const userData = require('@/data/users').default;
  const { saveProfile } = require('@/app/settings/actions');
  const { authOptions } = require('@/auth-options');
  const originalPassword = 'OriginalPassword123!';
  const newPassword = 'UpdatedPassword123!';
  const account = await userData.addUser({ username: 'profile-test', permissionLevel: 'user' }, originalPassword);
  const userId = new ObjectId(account.id);
  const deckId = await addDeck(userId, 'Profile test deck');
  const deck = await decks.findDeckByMongoId(userId, deckId.toString());
  const noteCollection = db.collection('card_performance');
  const { insertedId: noteId } = await noteCollection.insertOne({ deckId: deck._id, creator: account.username });
  const customCollection = db.collection('custom_cards');
  const customCard = { set: 'PROFILETEST', cn: 1 };
  const { insertedId: customCardId } = await customCollection.insertOne({
    ...customCard, name: 'Profile test card', notes: [{ creator: 'legacy-author', notes: 'Legacy note' }],
  });
  const deleteUrl = '/?id=' + noteId;
  const form = new FormData();
  for (const [key, value] of Object.entries({
    username: 'PROFILE-RENAMED', email: 'profile@example.com', currentPassword: 'IncorrectPassword123!',
    newPassword, confirmPassword: newPassword, permissionLevel: 'owner', userId: String(b),
  })) form.set(key, value);

  try {
    session = null;
    assert.match((await saveProfile(form)).error, /Sign in/);
    session = { user: { id: String(b), username: account.username } };
    assert.equal((await route('card-performance').DELETE(request(deleteUrl))).status, 404);

    session = { user: { id: account.id, username: account.username, permissionLevel: 'user' } };
    const added = await route('custom/card/[set]/[cn]/notes').POST(
      request('/', { note: 'Linked note' }), params({ set: customCard.set, cn: String(customCard.cn) }),
    );
    assert.equal(added.status, 200);
    const storedCard = await customCollection.findOne({ _id: customCardId });
    assert.ok(storedCard.notes[1].creatorId.equals(userId));
    assert.match((await saveProfile(form)).error, /Current password/);
    form.set('currentPassword', originalPassword);
    form.set('confirmPassword', 'OtherPassword123!');
    assert.match((await saveProfile(form)).error, /do not match/);
    form.set('confirmPassword', newPassword);
    assert.deepEqual(await saveProfile(form), {
      profile: { username: 'profile-renamed', email: 'profile@example.com' },
    });
    const token = await authOptions.callbacks.jwt({
      token: { userId: account.id, username: account.username, permissionLevel: 'user' },
      trigger: 'update',
      session: { userId: String(b), username: 'spoofed', permissionLevel: 'owner' },
    });
    assert.deepEqual(token, { userId: account.id, permissionLevel: 'user' });
    const refreshed = await authOptions.callbacks.session({ session: { user: {} }, token });
    assert.deepEqual(refreshed.user, { id: account.id, permissionLevel: 'user' });
    const card = await require('@/data/customCards').getCustomCard(customCard.set, customCard.cn);
    assert.deepEqual(card.notes.map(note => note.creator), ['legacy-author', 'profile-renamed']);
    assert.equal(Object.hasOwn(card.notes[1], 'creatorId'), false);
    await assert.rejects(userData.verifyUser('profile-renamed', originalPassword), /did not match/);
    assert.deepEqual(await userData.verifyUser('profile-renamed', newPassword), {
      id: account.id, username: 'profile-renamed', permissionLevel: 'user',
    });
    assert.equal((await db.collection('users').findOne({ _id: userId })).email, 'profile@example.com');
    assert.equal((await route('card-performance').DELETE(request(deleteUrl))).status, 200);

    form.set('currentPassword', newPassword);
    form.set('email', '');
    form.delete('newPassword');
    form.delete('confirmPassword');
    assert.deepEqual(await saveProfile(form), {
      profile: { username: 'profile-renamed', email: '' },
    });
    assert.equal(Object.hasOwn(await db.collection('users').findOne({ _id: userId }), 'email'), false);
  } finally {
    await noteCollection.deleteOne({ _id: noteId });
    await customCollection.deleteOne({ _id: customCardId });
    await db.collection('decks').deleteOne({ _id: deck._id });
    await db.collection('users').deleteOne({ _id: userId });
  }
});

test('ordinary users manage their own records and cannot submit an ownership override', async () => {
  session = { user: { id: String(a), permissionLevel: 'user' } };
  const response = await route('collection/[collection_type]/add_card').POST(request('/', { ...baseCard, cn: 'own', userId: String(b) }), params({ collection_type: 'bulk' }));
  assert.equal(response.status, 201);
  const own = await db.collection('bulk_cards').findOne({ userId: a, cn: 'own' });
  assert.ok(own);
  assert.equal(await db.collection('bulk_cards').findOne({ userId: b, cn: 'own' }), null);
  await cards.transferCard(a, 'bulk', 'trade-binder', String(own._id), 1);
  assert.equal((await db.collection('bulk_cards').findOne({ _id: own._id })).quant, 2);
  const moved = await db.collection('trade_binder').findOne({ userId: a, cn: 'own' });
  assert.equal(moved.quant, 1);
  await cards.removeCard(a, 'trade-binder', String(moved._id), 1);
  const da = await db.collection('decks').findOne({ userId: a });
  const ca = await db.collection('bulk_cards').findOne({ userId: a, cn: '1' });
  const foreignBefore = JSON.stringify(await db.collection('decks').find({ userId: b }).toArray());
  await decks.replaceProxyWithOwnedCard(a, String(da._id), 'tst', '1', 'bulk', String(ca._id));
  assert.equal((await decks.findDeckByMongoId(a, String(da._id))).cards[0].proxy, false);
  assert.equal(JSON.stringify(await db.collection('decks').find({ userId: b }).toArray()), foreignBefore);
  await decks.addPlannedChange(a, String(da._id), 'Out', 'In');
  await decks.removePlannedChange(a, String(da._id), 0);
  await decks.updateDeckSettings(a, String(da._id), 'A renamed', null, 'Metadata', 'Commander', null, true);
  assert.equal((await games.getGames(a))[0].deckName, 'A renamed');
  assert.equal((await games.getGames(b))[0].deckName, 'B');
});

test('missing ownership stays invisible; migration dry-run, preservation, indexes and reruns', async () => {
  const legacy = { ...baseCard, _id: new ObjectId(), cn: 'legacy' };
  await db.collection('bulk_cards').insertOne(legacy);
  await assert.rejects(cards.getCardByMongoId(a, String(legacy._id)), /not found/);
  const before = await snapshot();
  await assert.rejects(migration.migrateOwnership(db, 'missing'), /exactly one/);
  const dry = await migration.migrateOwnership(db, 'a');
  assert.equal(dry.mode, 'dry-run');
  assert.equal(dry.collections.bulk_cards.missing, 1);
  assert.equal(await snapshot(), before);
  const applied = await migration.migrateOwnership(db, 'a', { apply: true });
  assert.equal(applied.collections.bulk_cards.assigned, 1);
  const owned = await cards.getCardByMongoId(a, String(legacy._id));
  assert.equal(String(owned.userId), String(a));
  assert.equal((await db.collection('bulk_cards').findOne({ userId: b })).quant, 3);
  const after = await snapshot();
  const rerun = await migration.migrateOwnership(db, 'a', { apply: true });
  assert.equal(rerun.collections.bulk_cards.assigned, 0);
  assert.equal(await snapshot(), after);
  await db.collection('bulk_cards').createIndex({ cn: 1, userId: 1 }, { unique: true });
  await db.collection('games').createIndex({ notes: 1 }, { unique: true, partialFilterExpression: { notes: 'unique' } });
  const bad = await migration.migrateOwnership(db, 'a');
  assert.equal(bad.blockingIndexes.length, 1);
  await assert.rejects(migration.migrateOwnership(db, 'a', { apply: true }), /blocked/);
  await db.collection('games').dropIndex('notes_1');
  const malformedId = new ObjectId();
  await db.collection('games').insertOne({ ...gameInput, _id: malformedId, userId: 'not-an-objectid', deckId: new ObjectId() });
  const malformed = await migration.migrateOwnership(db, 'a');
  assert.equal(malformed.issues.length, 2);
  await assert.rejects(migration.migrateOwnership(db, 'a', { apply: true }), /blocked/);
});

// Main added these operations after the isolation branch diverged.
test('rebased main features preserve behavior and reject foreign ownership', async () => {
  const ownDeck = await addDeck(a, 'Rebase regression', false);
  const foreignDeck = await addDeck(b, 'Foreign regression', false);
  const ownId = String(ownDeck), foreignId = String(foreignDeck);
  await decks.makeCardProxy(a, ownId, 'cards', 'tst', '1', 'nonfoil');
  assert.equal((await decks.findDeckByMongoId(a, ownId)).cards[0].proxy, true);
  await decks.setProxyImage(a, ownId, 'cards', 'tst', '1', 'nonfoil', 'https://example.com/proxy.jpg');
  await decks.replaceCardVersion(a, ownId, 'tst', '1', 'new', '2');
  assert.equal((await decks.findDeckByMongoId(a, ownId)).cards[0].set, 'new');
  const before = await snapshot();
  await assert.rejects(decks.makeCardProxy(a, foreignId, 'cards', 'tst', '1', 'nonfoil'), /not found/);
  await assert.rejects(decks.setProxyImage(a, foreignId, 'cards', 'tst', '1', 'nonfoil', 'https://example.com/x.jpg'), /not found/);
  await assert.rejects(decks.replaceCardVersion(a, foreignId, 'tst', '1', 'new', '2'), /not found/);
  await assert.rejects(decks.applyPlannedChange(a, foreignId, 0), /not found/);
  assert.equal(await snapshot(), before);
  session = { user: { id: String(a), username: 'a', permissionLevel: 'user' } };
  const deniedNotes = await route('card-performance').GET(request('/?set=tst&cn=1&deckId=' + foreignId));
  assert.equal(deniedNotes.status, 404);
  await decks.addPlannedChange(a, ownId, 'Test Card', 'Replacement');
  await db.collection('decks').updateOne({ _id: ownDeck }, { $set: { maybeboard: [{ ...baseCard, name: 'Replacement', set: 'rep', cn: '3', quant: 1 }] } });
  await decks.applyPlannedChange(a, ownId, 0);
  assert.equal((await decks.findDeckByMongoId(a, ownId)).cards[0].name, 'Replacement');
  assert.ok((await decks.getDeckOverviews(a)).every(deck => String(deck.userId) === String(a)));
  assert.ok((await cards.getAllCards(a, 'watchlist')).every(card => String(card.userId) === String(a)));
  const gameId = await games.addGame(a, { ...gameInput, deckId: ownId });
  await games.updateGame(a, gameId, { ...gameInput, deckId: ownId, result: 'loss' });
  assert.equal((await games.getDeckOverviewStats(a))[ownId].winPercent, 0);
  assert.equal((await games.getDeckOverviewStats(b))[ownId], undefined);
  await assert.rejects(games.updateGame(a, gameId, { ...gameInput, deckId: foreignId }), /not found/);
  await assert.rejects(games.updateGame(b, gameId, gameInput), /not found/);
});

test('only owners can publish and revoke a limited public deck list', async () => {
  const id = String(await addDeck(a));
  const publish = (user, value) => decks.updateDeckSettings(user, id, 'Shared', null, 'Author', 'Commander', null, false, 'Private', true, value);
  assert.equal(await decks.findPublicDeck(id), null);
  await assert.rejects(publish(b, true), /not found/);
  await assert.rejects(publish(a, 'true'), /boolean/);
  await publish(a, true);
  assert.equal(await decks.ownsDeck(a, id), true);
  assert.equal(await decks.ownsDeck(b, id), false);
  const { updatedAt, proxy, ...visibleCard } = baseCard;
  assert.deepEqual(await decks.findPublicDeck(id), {
    name: 'Shared', owner: 'Author', format: 'Commander',
    cards: [{ ...visibleCard, image: 'https://api.scryfall.com/cards/tst/1?format=image', tag: undefined, quant: 1 }], sideboard: [],
  });
  assert.equal(await decks.findDeckByMongoId(b, id), null);
  await publish(a, false);
  assert.equal(await decks.findPublicDeck(id), null);
});

test('public sections are independently opt-in and settings stay owner-only', async () => {
  const _id = await addDeck(a);
  const deckId = String(_id);
  await db.collection('decks').updateOne({ _id }, { $set: {
    maybeboard: [{ ...baseCard, name: 'Physical', proxy: true }],
    wishlist: [{ ...baseCard, name: 'Online' }],
    changes: [{ cardIn: 'Physical', cardOut: 'Test Card', date: new Date() }],
  } });
  await games.addGame(a, { ...gameInput, deckId, notes: 'Private game note' });
  const save = publicOptions => route('decks/[deck_id]/settings').POST(request('/', {
    name: 'Test', owner: 'Author', format: 'Commander', isPublic: true, publicOptions,
  }), params({ deck_id: deckId }));
  const all = { proxies: true, maybeboards: true, plannedSwaps: true, games: true };
  session = null;
  assert.equal((await save(all)).status, 401);
  session = { user: { id: String(b), permissionLevel: 'user' } };
  assert.equal((await save(all)).status, 400);
  session = { user: { id: String(a), permissionLevel: 'user' } };
  assert.equal((await save({ ...all, games: 'true' })).status, 400);
  assert.equal(await decks.findPublicDeck(deckId), null);
  for (let mask = 0; mask < 16; mask++) {
    const options = Object.fromEntries(Object.keys(all).map((key, i) => [key, Boolean(mask & (1 << i))]));
    assert.equal((await save(options)).status, 200);
    const view = await decks.findPublicDeck(deckId);
    assert.equal(view.cards[0].proxy, options.proxies ? true : undefined);
    assert.equal(view.cards[0].image === baseCard.image, options.proxies);
    assert.equal(view.maybeboard?.[0].name, options.maybeboards ? 'Physical' : undefined);
    assert.equal(view.maybeboard?.[0].proxy, options.maybeboards && options.proxies ? true : undefined);
    assert.equal(view.wishlist?.[0].name, options.maybeboards ? 'Online' : undefined);
    assert.equal(view.changes?.[0].cardIn, options.plannedSwaps ? 'Physical' : undefined);
    assert.equal(view.games?.length, options.games ? 1 : undefined);
    assert.equal(view.stats?.wins, options.games ? 1 : undefined);
    assert.doesNotMatch(JSON.stringify(view), /Private game note|"(userId|deckId|_id)":/);
  }
});

test('EDH brackets are optional, editable and cleared on format changes', async () => {
  session = { user: { id: String(a), permissionLevel: 'user' } };
  const body = { name: 'Bracket test', owner: 'Author', format: 'EDH', bracket: 1 };
  const response = await route('decks/add_deck').POST(request('/', body));
  assert.equal(response.status, 201);
  const { objId } = await response.json();
  const save = (bracket, format = 'EDH') => route('decks/[deck_id]/settings').POST(
    request('/', { ...body, format, bracket, isPublic: true }), params({ deck_id: objId }));
  const { deckFormatLabel } = require('@/utils/edhBracket');
  const read = async () => (await decks.getDeckOverviews(a)).find(d => String(d._id) === objId).bracket;
  assert.equal(await read(), 1);
  await save(5);
  assert.equal(await read(), 5);
  assert.equal(deckFormatLabel(await decks.findPublicDeck(objId)), 'EDH (B5)');
  await save(null);
  assert.equal(deckFormatLabel(await decks.findPublicDeck(objId)), 'EDH');
  assert.equal(await read(), undefined);
  await save(3);
  await save(undefined, 'Modern');
  assert.equal(await read(), undefined);
  for (const value of [0, 6, 2.5, '1']) {
    await assert.rejects(decks.addDeck(a, 'Invalid', null, 'Author', 'EDH', null, false, true, value), /bracket/);
  }
  await assert.rejects(decks.addDeck(a, 'Invalid', null, 'Author', 'Modern', null, false, true, 1), /bracket/);
});
