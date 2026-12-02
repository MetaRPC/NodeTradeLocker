// Runs against an in-process gRPC server. No network.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const grpc = require('@grpc/grpc-js');
const { TradeLockerAccount, TradeLockerService, TradeLockerSugar, ApiException, TradeOutcomeUnknownError } = require('../src/index.js');
const { startFake, tradeCalls } = require('./fake.js');

let fake, s, account;
beforeEach(async () => { fake = await startFake(); s = fake.s; account = fake.account; });
afterEach(() => fake.stop());

async function caught(promise) {
  try { await promise; } catch (e) { return e; }
  assert.fail('expected an error');
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(condition) { for (let i = 0; i < 200 && !condition(); i++) await sleep(10); assert.ok(condition()); }

async function signIn() {
  await account.authenticateWithPassword('a@example.com', 'secret', 'DEMO');
  return account.connect(account.accounts[0].accountId);
}

// ---------------------------------------------------------------- sign-in

test('sign-in sends the key without an id and connect sets the id', async () => {
  const data = await signIn();
  assert.equal(s.keyOnAuth, 'key-1');
  assert.equal(s.idOnAuth, undefined);
  assert.equal(s.auth.getEmail(), 'a@example.com');
  assert.equal(s.auth.getServer(), 'DEMO');
  assert.equal(account.grantId, 'grant-1');
  assert.deepEqual(account.accounts[0], { accountId: '42', accountNumber: '1001', name: '', currency: 'USD', live: false });
  assert.equal(await new TradeLockerService(account).balance(), '10000.12345678');
  assert.equal(account.id, data.id);
  assert.equal(s.idOnSummary, account.id);
  assert.equal(s.keyOnSummary, 'key-1');
});

test('connect sends a fresh GUID when the user gave none, and the id of the user when there is one', async () => {
  await signIn();
  const first = s.idOnConnect;
  assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-/);
  assert.equal(account.id, first);
  await account.connect('43');
  assert.notEqual(s.idOnConnect, first);
  assert.deepEqual(account.connectionIds, [first, s.idOnConnect]);
  const id = '11111111-2222-3333-4444-555555555555';
  const own = new TradeLockerAccount({ apiKey: 'key-1', grpcServer: `http://127.0.0.1:${fake.port}`, id });
  await own.connect('42', 'grant-1');
  assert.equal(s.idOnConnect, id);
  await own.connect('42', 'grant-1');
  assert.equal(s.idOnConnect, id);
  assert.deepEqual(own.connectionIds, [id]);
  own.close();
});

test('the id the service answers is the one that counts', async () => {
  s.forceId = '99999999-2222-3333-4444-555555555555';
  await signIn();
  assert.equal(account.id, s.forceId);
  assert.deepEqual(account.connectionIds, [s.forceId]);
});

test('a lost Connect answer names the id that was tried, so it can be repeated or disconnected', async () => {
  s.connectFailure = { code: grpc.status.UNAVAILABLE, details: 'lost' };
  const e = await caught(account.connect('42', 'grant-1'));
  assert.equal(e.connectionId, s.idOnConnect);
  assert.equal(account.id, '');
  s.connectFailure = null;
  await account.connect('42', 'grant-1', { connectionId: e.connectionId });
  assert.equal(s.idOnConnect, e.connectionId);
  assert.equal(account.id, e.connectionId);
  await assert.rejects(account.connect('42', 'grant-1', { connectionId: 'nope' }), TypeError);
});

test('every connection can be disconnected and stays listed until then', async () => {
  await signIn();
  const first = account.id;
  await account.connect('43');
  const second = account.id;
  await account.disconnect(first);
  assert.deepEqual(account.connectionIds, [second]);
  assert.equal(account.id, second);
  await account.disconnect();
  assert.deepEqual(account.connectionIds, []);
  assert.deepEqual(s.disconnected, [first, second]);
  await assert.rejects(account.disconnect({}), TypeError);
  await account.connect('42');
  s.disconnectFailure = { code: grpc.status.UNAVAILABLE, details: 'down' };
  await caught(account.disconnect());
  assert.equal(account.connectionIds.length, 1, 'not closed, so still listed');
  s.disconnectFailure = { code: grpc.status.NOT_FOUND, details: 'TERMINAL_INSTANCE_NOT_FOUND: gone' };
  await caught(account.disconnect());
  assert.deepEqual(account.connectionIds, []);
});

test('a refused connect keeps the reason and is not retried', async () => {
  const e = await caught(account.connect('42', 'wrong'));
  assert.ok(e instanceof ApiException);
  assert.equal(e.code, 'GRANT_NOT_FOUND');
  assert.equal(e.statusCode, grpc.status.NOT_FOUND);
  assert.equal(s.connectCalls, 1);
  assert.equal(account.id, '');
  assert.equal(account.grantId, '');
});

test('connect is not retried when the service is unavailable', async () => {
  s.connectFailure = { code: grpc.status.UNAVAILABLE, details: 'SERVICE_STARTING: wait' };
  assert.equal((await caught(account.connect('42', 'grant-1'))).code, 'SERVICE_STARTING');
  assert.equal(s.connectCalls, 1);
});

test('a blank key never reaches the service', () => {
  const before = process.env.MRPC_API_KEY;
  try {
    delete process.env.MRPC_API_KEY;
    const a = new TradeLockerAccount({ apiKey: '  ' });
    assert.equal(a.apiKey, 'TRIAL');
    assert.equal(a.isTrial, true);
    assert.equal(a.grpcServer, 'tl.mrpc.pro:443');
    a.close();
    process.env.MRPC_API_KEY = '   ';
    const b = new TradeLockerAccount();
    assert.equal(b.apiKey, 'TRIAL');
    b.close();
    process.env.MRPC_API_KEY = ' env-key ';
    const c = new TradeLockerAccount();
    assert.equal(c.apiKey, 'env-key');
    assert.equal(c.isTrial, false);
    c.close();
  } finally {
    if (before === undefined) delete process.env.MRPC_API_KEY; else process.env.MRPC_API_KEY = before;
  }
  assert.throws(() => new TradeLockerAccount({ apiKey: 'k', id: 'not-a-guid' }), TypeError);
  assert.throws(() => new TradeLockerAccount({ apiKey: 'k', id: '{11111111-2222-3333-4444-555555555555}' }), TypeError);
});

test('without TLS only this computer is accepted', () => {
  for (const bad of ['http://tl.mrpc.pro:443', 'http://localhost.evil.example:80', 'http://localhost@evil.example:80', 'http://10.0.0.5:80', 'ftp://localhost', 'https://tl.mrpc.pro/path', 'unix:/tmp/x', 'a b']) {
    assert.throws(() => new TradeLockerAccount({ apiKey: 'k', grpcServer: bad }), TypeError, bad);
  }
  for (const [good, target] of [['http://localhost:5000', 'localhost:5000'], ['http://[::1]:5000', '[::1]:5000'], ['http://127.0.0.1:5000/', '127.0.0.1:5000'], ['https://tl.mrpc.pro', 'tl.mrpc.pro:443'], ['tl.mrpc.pro', 'tl.mrpc.pro:443']]) {
    const a = new TradeLockerAccount({ apiKey: 'k', grpcServer: good });
    assert.equal(a.grpcServer, target);
    a.close();
  }
});

// ---------------------------------------------------------------- reads

test('reads are retried twice at most', async () => {
  s.failReads = 2;
  assert.equal((await account.symbols()).instruments.length, 1);
  assert.equal(s.symbolsCalls, 3);
  s.failReads = 5; s.symbolsCalls = 0;
  assert.equal((await caught(account.symbols())).code, 'SERVICE_STARTING');
  assert.equal(s.symbolsCalls, 3);
});

test('a read is retried on UNAVAILABLE only', async () => {
  s.failReads = 5; s.readFailure = grpc.status.INTERNAL;
  await caught(account.symbols());
  assert.equal(s.symbolsCalls, 1);
});

test('positions can be filtered by symbol', async () => {
  const service = new TradeLockerService(account);
  assert.equal((await service.positions()).length, 2);
  assert.deepEqual((await service.positions('EURUSD')).map((p) => p.id), ['p1']);
});

test('a value the service did not send is undefined, never zero', async () => {
  assert.deepEqual(await new TradeLockerService(account).quote('EURUSD'), { bid: '1.10', ask: undefined });
  assert.equal(await new TradeLockerService(account).equity(), undefined);
  const { positions: [p] } = await account.openedOrders();
  assert.ok(!('profit' in p) && !('openedMs' in p));
});

test('64-bit integers keep every digit', async () => {
  assert.equal((await signIn()).createdMs, '9007199254740993');
  await account.history({ fromMs: 9007199254740993n, toMs: '9007199254740995', limit: 10 });
  assert.equal(s.history.getFromMs(), '9007199254740993');
  assert.equal(s.history.getToMs(), '9007199254740995');
  await assert.rejects(account.history({ fromMs: 9007199254740993, toMs: '2' }), TypeError);
});

test('reconnect sends the force flag only when asked', async () => {
  await account.reconnect();
  assert.equal(s.force, false);
  await account.reconnect(true);
  assert.equal(s.force, true);
});

test('every read works and an empty reply to ConnectByToken is an error', async () => {
  assert.equal((await account.getCapabilities()).provider, 'tradelocker');
  await account.journal(); await account.symbolInfo('7'); await account.requiredMargin({ symbolId: '7', side: 'buy', quantity: '1' });
  await account.bars({ symbolId: '7', period: 'M1' }); await account.disconnect();
  assert.equal((await caught(account.connectByToken())).code, 'EMPTY_REPLY');
});

// ---------------------------------------------------------------- trading

const LOST = ['UNAVAILABLE', 'DEADLINE_EXCEEDED', 'UNKNOWN', 'INTERNAL', 'CANCELLED'];
for (const status of LOST) {
  test(`a trade that lost its answer is never sent again: ${status}`, async () => {
    s.sendFailure = grpc.status[status];
    const e = await caught(new TradeLockerSugar(account).buyMarket('EURUSD', '1000'));
    assert.ok(e instanceof TradeOutcomeUnknownError && e instanceof ApiException);
    assert.equal(s.calls.orderSend, 1);
    assert.equal(e.operation, 'OrderSend');
    assert.equal(e.code, 'TRADE_OUTCOME_UNKNOWN');
    assert.equal(e.statusCode, grpc.status[status]);
    assert.equal(e.clientRequestId, s.last.getClientRequestId());
    assert.equal(e.clientRequestId.length, 32);
    assert.equal(e.connectionId, account.id);
    const command = await new TradeLockerService(account).resolveOutcome(e);
    assert.equal(command.state, 'COMPLETED');
    assert.equal(command.clientRequestId, e.clientRequestId);
    assert.equal(s.calls.orderSend, 1);
  });
  for (const [method, request] of Object.entries(tradeCalls)) {
    test(`${method} is sent exactly once: ${status}`, async () => {
      s.sendFailure = grpc.status[status];
      const e = await caught(account[method](request));
      await sleep(20);
      assert.equal(s.calls[method], 1);
      assert.ok(e instanceof TradeOutcomeUnknownError);
      assert.equal(e.operation, method[0].toUpperCase() + method.slice(1));
      assert.equal(e.clientRequestId, s.last.getClientRequestId());
    });
  }
}

test('a trade without an answer in time is an unknown outcome, sent once', async () => {
  s.hangTrades = true; account.callTimeoutMs = 200;
  const e = await caught(account.positionClose(tradeCalls.positionClose));
  assert.ok(e instanceof TradeOutcomeUnknownError);
  assert.equal(e.statusCode, grpc.status.DEADLINE_EXCEEDED);
  assert.equal(s.calls.positionClose, 1);
});

test('a trade the caller cancelled after sending is an unknown outcome; cancelled before sending it is not', async () => {
  s.hangTrades = true;
  const abort = new AbortController();
  s.onTradeCall = () => abort.abort();
  const e = await caught(account.orderSend(tradeCalls.orderSend, { signal: abort.signal }));
  assert.ok(e instanceof TradeOutcomeUnknownError);
  assert.equal(e.statusCode, grpc.status.CANCELLED);
  const early = await caught(account.orderSend(tradeCalls.orderSend, { signal: abort.signal }));
  assert.ok(!(early instanceof TradeOutcomeUnknownError));
  assert.equal(early.code, 'CANCELLED');
  assert.equal(s.calls.orderSend, 1);
});

test('an unknown execution is not reported as finished', async () => {
  s.sendFailure = grpc.status.UNAVAILABLE; s.commandState = 'EXECUTION_UNKNOWN';
  const e = await caught(new TradeLockerSugar(account).buyMarket('EURUSD', '1'));
  const command = await new TradeLockerService(account).resolveOutcome(e, { timeoutMs: 1200 });
  assert.equal(command.state, 'EXECUTION_UNKNOWN');
  assert.ok(s.getCommandCalls >= 3);
  assert.equal(s.calls.orderSend, 1);
});

test('a command the service does not know resolves to undefined, but not at the first answer', async () => {
  s.sendFailure = grpc.status.UNAVAILABLE; s.missingCommand = true;
  const e = await caught(new TradeLockerSugar(account).buyMarket('EURUSD', '1'));
  assert.equal(await new TradeLockerService(account).resolveOutcome(e, { noRecordMs: 600 }), undefined);
  assert.ok(s.getCommandCalls >= 3);
  assert.equal(s.calls.orderSend, 1);
});

test('only the text "Command not found." means no record', async () => {
  s.sendFailure = grpc.status.UNAVAILABLE;
  s.commandAnswers = [{ code: grpc.status.NOT_FOUND, details: 'TERMINAL_INSTANCE_NOT_FOUND: gone' }];
  const e = await caught(new TradeLockerSugar(account).buyMarket('EURUSD', '1'));
  assert.equal((await caught(new TradeLockerService(account).resolveOutcome(e))).code, 'TERMINAL_INSTANCE_NOT_FOUND');
});

test('resolve keeps asking through outages and returns the final state', async () => {
  s.sendFailure = grpc.status.UNAVAILABLE;
  const e = await caught(new TradeLockerSugar(account).buyMarket('EURUSD', '1'));
  const down = { code: grpc.status.UNAVAILABLE, details: 'down' };
  s.commandAnswers = [down, down, down, { code: grpc.status.DEADLINE_EXCEEDED, details: 'slow' }, { code: grpc.status.FAILED_PRECONDITION, details: 'RATE_LIMITED' },
    { code: grpc.status.NOT_FOUND, details: 'Command not found.' }, 'ACCEPTED', 'DISPATCHING', 'SUBMITTED', 'EXECUTION_UNKNOWN', 'COMPLETED'];
  assert.equal((await new TradeLockerService(account).resolveOutcome(e)).state, 'COMPLETED');
  assert.equal(s.calls.orderSend, 1);
});

test('when the service stays away resolve throws the original error again', async () => {
  s.sendFailure = grpc.status.UNAVAILABLE;
  const e = await caught(new TradeLockerSugar(account).buyMarket('EURUSD', '1'));
  s.commandAnswers = Array(50).fill({ code: grpc.status.UNAVAILABLE, details: 'down' });
  assert.equal(await caught(new TradeLockerService(account).resolveOutcome(e, { timeoutMs: 1500 })), e);
});

test('resolve asks the connection the trade was sent on, also after a new connect', async () => {
  await signIn();
  const first = account.id;
  s.sendFailure = grpc.status.UNAVAILABLE;
  const e = await caught(new TradeLockerSugar(account).buyMarket('EURUSD', '1'));
  assert.equal(e.connectionId, first);
  await account.connect('43');
  assert.equal((await new TradeLockerService(account).resolveOutcome(e)).connectionId, first);
  assert.deepEqual(s.commandIds, [first]);
  s.sendFailure = null;
  const c = await account.orderSend(tradeCalls.orderSend);
  const second = account.id;
  assert.equal(c.connectionId, second);
  await account.connect('42');
  s.commandIds = [];
  await new TradeLockerService(account).waitForResult(c);
  await account.getCommand('OrderSend', 'my-request-1', { connectionId: first });
  assert.deepEqual(s.commandIds, [second, first]);
});

test('waitForResult waits until the state is final and never claims success', async () => {
  const service = new TradeLockerService(account);
  const c = await service.order({ symbol: 'EURUSD', side: 'buy', type: 'market', quantity: '1' });
  assert.equal(c.state, 'SUBMITTED');
  s.commandOrderId = 'o7'; // a market order is not finished only because it has an order id
  s.commandAnswers = ['SUBMITTED', 'DISPATCHING', 'REJECTED'];
  assert.equal((await service.waitForResult(c)).state, 'REJECTED');
  assert.equal(s.getCommandCalls, 3);
  s.commandState = 'SUBMITTED';
  assert.equal((await service.waitForResult({ operation: 'OrderSend', clientRequestId: c.clientRequestId }, { timeoutMs: 700 })).state, 'SUBMITTED');
  s.commandAnswers = Array(50).fill({ code: grpc.status.UNAVAILABLE, details: 'down' });
  assert.equal(await service.waitForResult(c, { timeoutMs: 700 }), c, 'the last known command');
  s.commandAnswers = [];
  const calls = s.getCommandCalls;
  const done = { ...c, state: 'COMPLETED' };
  assert.equal(await service.waitForResult(done), done);
  assert.equal(s.getCommandCalls, calls, 'a final command is not asked about');
  assert.equal(s.calls.orderSend, 1);
  await assert.rejects(service.waitForResult({}), TypeError);
});

test('a resting limit order is returned as soon as its order id is known', async () => {
  const service = new TradeLockerService(account);
  const c = await service.order({ symbol: 'EURUSD', side: 'buy', type: 'limit', quantity: '1', price: '1' });
  assert.equal(c.orderType, 'limit');
  s.commandState = 'SUBMITTED'; s.commandOrderId = 'o7';
  assert.equal((await service.waitForResult(c)).orderId, 'o7');
  assert.equal(s.getCommandCalls, 1);
  s.sendFailure = grpc.status.UNAVAILABLE;
  const e = await caught(service.order({ symbol: 'EURUSD', side: 'sell', type: 'stop', quantity: '1', price: '1' }));
  assert.equal(e.orderType, 'stop');
  assert.equal((await service.resolveOutcome(e)).state, 'SUBMITTED');
  assert.equal(s.getCommandCalls, 2);
});

test('buyMarketAndWait reports the position with its real size', async () => {
  const sugar = new TradeLockerSugar(account);
  s.commandPositionId = 'p9';
  s.positions = (n) => (n === 1 ? [['p1', '7']] : [['p1', '7'], ['p9', '7', 'buy', '500']]);
  const byId = await sugar.buyMarketAndWait('EURUSD', '1000', { clientRequestId: 'and-wait-1' });
  assert.deepEqual([byId.command.state, byId.position.id, byId.position.quantity], ['COMPLETED', 'p9', '500']);
  assert.equal(s.last.getClientRequestId(), 'and-wait-1');
  s.commandPositionId = ''; s.openedCalls = 0; // the position id is not told: compare before and after
  assert.equal((await sugar.buyMarketAndWait('EURUSD', '1000')).position.id, 'p9');
  s.openedCalls = 0;
  s.positions = (n) => (n === 1 ? [['p1', '7']] : [['p1', '7', 'buy', '1600.50']]); // netting: the old position grew
  assert.equal((await sugar.buyMarketAndWait('EURUSD', '1000')).position.quantity, '1600.50');
  s.openedCalls = 0;
  s.positions = (n) => (n === 1 ? [] : [['p3', '7', 'sell'], ['p4', '8']]); // other side, other symbol
  assert.equal((await sugar.buyMarketAndWait('EURUSD', '1000')).position, undefined);
});

test('buyMarketAndWait never loses a trade', async () => {
  const sugar = new TradeLockerSugar(account);
  s.positions = (n) => (n === 1 ? [] : { code: grpc.status.FAILED_PRECONDITION, details: 'REAUTHENTICATION_REQUIRED' });
  const r = await sugar.buyMarketAndWait('EURUSD', '1');
  assert.equal(r.command.state, 'COMPLETED');
  assert.equal(r.positionsError.code, 'REAUTHENTICATION_REQUIRED');
  s.openedCalls = 0; s.commandState = 'REJECTED';
  assert.deepEqual(Object.keys(await sugar.sellMarketAndWait('EURUSD', '1')), ['command']);
  s.openedCalls = 0; s.sendFailure = grpc.status.UNAVAILABLE; s.missingCommand = true;
  const e = await caught(sugar.buyMarketAndWait('EURUSD', '1'));
  assert.ok(e instanceof TradeOutcomeUnknownError);
  assert.equal(e.clientRequestId, s.last.getClientRequestId());
  assert.equal(s.calls.orderSend, 3);
});

// ---------------------------------------------------------------- one operation, one connection

test('an order that waits for the symbol list stays on its account when another account is connected', async () => {
  await signIn();
  const first = account.id;
  s.symbolsDelay = 200;
  const sugar = new TradeLockerSugar(account);
  const order = sugar.buyMarket('EURUSD', '1');
  const closing = sugar.close('p1');
  await account.connect('43');
  await order; await closing;
  assert.deepEqual(s.sent.map((x) => x.id), [first, first]);
  assert.deepEqual(s.sent.map((x) => x.name).sort(), ['orderSend', 'positionClose']);
  assert.equal(s.sent.find((x) => x.name === 'orderSend').request.getSymbolId(), '7');
});

test('the retry of a read stays on its connection', async () => {
  await signIn();
  const first = account.id;
  s.summaryFailures = [{ code: grpc.status.UNAVAILABLE, details: 'down' }];
  const read = account.accountSummary();
  await until(() => s.summaryFailures.length === 0);
  await account.connect('43');
  await read;
  assert.deepEqual(s.summaryIds, [first, first]);
});

test('a stream stays on its connection when it subscribes again', async () => {
  await signIn();
  const first = account.id;
  const stream = account.onQuotes(['7']);
  await account.connect('43'); // before the first event was asked for
  let n = 0;
  for await (const _ of stream) if (++n === 2) break;
  assert.deepEqual(s.streamIds, [first, first]);
});

test('a symbol list belongs to its connection', async () => {
  await signIn();
  const service = new TradeLockerService(account), sugar = new TradeLockerSugar(service);
  await sugar.buyMarket('EURUSD', '1');
  const first = account.id;
  await account.connect('43');
  await sugar.buyMarket('EURUSD', '1');
  assert.deepEqual(s.sent.map((x) => [x.id, x.request.getSymbolId()]), [[first, '7'], [account.id, '41']]);
  s.positions = () => [['a', '41'], ['b', '7']];
  assert.deepEqual((await service.positions('EURUSD')).map((p) => p.id), ['a']);
  assert.equal((await service.symbol('EURUSD', { connectionId: first })).id, '7');
  assert.equal(s.symbolsCalls, 2, 'one list per connection');
});

test('an empty symbol list is not kept and a miss reads the list once more', async () => {
  const service = new TradeLockerService(account);
  s.symbolLists = [[]];
  assert.equal((await caught(service.symbol('EURUSD'))).code, 'SYMBOL_NOT_FOUND');
  assert.equal((await service.symbol('EURUSD')).id, '7');
  s.symbols = [['7', 'EURUSD'], ['8', 'NEW']];
  assert.equal((await service.symbol('NEW')).id, '8');
  assert.equal(s.symbolsCalls, 3);
  assert.equal((await caught(service.symbol('NOPE'))).code, 'SYMBOL_NOT_FOUND');
  assert.equal(s.symbolsCalls, 4);
});

test('a symbol name is never guessed', async () => {
  const service = new TradeLockerService(account);
  s.symbols = [['1', 'US30'], ['2', 'us30'], ['3', 'Twin'], ['4', 'Twin'], ['5', '9'], ['9', 'GOLD']];
  assert.equal((await service.symbol('US30')).id, '1');
  assert.equal((await service.symbol('us30')).id, '2');
  for (const name of ['Us30', 'Twin', 'twin']) {
    const e = await caught(service.order({ symbol: name, side: 'buy', type: 'market', quantity: '1' }));
    assert.equal(e.code, 'SYMBOL_AMBIGUOUS', name);
    assert.ok(e.clientRequestId && e instanceof ApiException);
  }
  assert.equal((await service.symbol('gold')).id, '9');
  assert.equal((await service.symbol('9')).id, '5', 'a name wins over an id');
  assert.equal((await service.symbolById('9')).id, '9');
  assert.equal((await service.symbol('3')).id, '3');
  assert.equal((await caught(service.symbolById('GOLD'))).code, 'SYMBOL_NOT_FOUND');
  assert.deepEqual(s.calls, {});
});

test('a connection can be named for one call', async () => {
  await signIn();
  await account.accountSummary({ connectionId: 'other' });
  assert.equal(s.idOnSummary, 'other');
  await account.orderSend(tradeCalls.orderSend, { connectionId: 'other' });
  assert.equal(s.lastId, 'other');
});

// ---------------------------------------------------------------- refusals

test('every error of a trading call carries the request id and the connection', async () => {
  await signIn();
  const service = new TradeLockerService(account), sugar = new TradeLockerSugar(service);
  s.sendFailure = grpc.status.PERMISSION_DENIED; s.sendDetail = 'API_KEY_READ_ONLY: no trading';
  const refused = await caught(account.orderSend({ ...tradeCalls.orderSend, clientRequestId: 'refused-1' }));
  assert.deepEqual([refused.clientRequestId, refused.connectionId], ['refused-1', account.id]);
  for (const call of [() => service.order({ symbol: 'EURUSD', side: 'long', type: 'market', quantity: '1', clientRequestId: 'my-order-1' }), () => service.order({ symbol: 'NOPE', side: 'buy', type: 'market', quantity: '1', clientRequestId: 'my-order-1' }), () => account.orderCancel({ orderId: '', clientRequestId: 'my-order-1' })]) {
    assert.equal((await caught(call())).clientRequestId, 'my-order-1');
  }
  assert.ok((await caught(sugar.close('gone'))).clientRequestId);
});

const REFUSED = [['INVALID_ARGUMENT', 'limit'], ['NOT_FOUND', 'x'], ['ALREADY_EXISTS', 'client_request_id was used with a different payload.'], ['PERMISSION_DENIED', 'API key does not allow trading.'],
  ['FAILED_PRECONDITION', 'MARKET_CLOSED'], ['UNAUTHENTICATED', 'API_KEY_INVALID: x'], ['RESOURCE_EXHAUSTED', 'AUTHORITY_BUSY: x']];
const NOT_REFUSED = [['RESOURCE_EXHAUSTED', 'too large'], ['UNIMPLEMENTED', 'x'], ['ABORTED', 'x'], ['DATA_LOSS', 'X_Y: z'], ['UNAVAILABLE', 'SERVICE_STARTING: wait'], ['INTERNAL', 'X_Y: z'],
  ['PERMISSION_DENIED', 'Protocol not secure enough'], ['UNAUTHENTICATED', 'Received HTTP status code 401']];
test('only a real refusal is a refusal', async () => {
  for (const [list, lost] of [[REFUSED, false], [NOT_REFUSED, true]]) {
    for (const [status, detail] of list) {
      s.sendFailure = grpc.status[status]; s.sendDetail = detail;
      const e = await caught(account.orderSend(tradeCalls.orderSend));
      assert.equal(e instanceof TradeOutcomeUnknownError, lost, `${status} ${detail}`);
      assert.ok(e.clientRequestId);
    }
  }
});

test('a detail that is one token is the code', async () => {
  for (const [detail, code] of [['REAUTHENTICATION_REQUIRED', 'REAUTHENTICATION_REQUIRED'], ['HTTP_401', 'HTTP_401'], ['RATE_LIMITED: wait', 'RATE_LIMITED'], ['Not a token', 'FAILED_PRECONDITION'], ['AB', 'FAILED_PRECONDITION'], ['TWO TOKENS', 'FAILED_PRECONDITION']]) {
    s.summaryFailures = [{ code: grpc.status.FAILED_PRECONDITION, details: detail }];
    assert.equal((await caught(account.accountSummary())).code, code);
  }
});

test('a command state this version does not know is never taken for a known one', async () => {
  s.commandState = 99;
  assert.equal((await account.getCommand('OrderSend', 'my-request-1')).state, 'UNRECOGNIZED_99');
});

test('a refused trade is an ordinary error', async () => {
  s.sendFailure = grpc.status.PERMISSION_DENIED; s.sendDetail = 'API_KEY_READ_ONLY: no trading';
  const e = await caught(new TradeLockerSugar(account).sellMarket('EURUSD', '1'));
  assert.ok(!(e instanceof TradeOutcomeUnknownError));
  assert.equal(e.code, 'API_KEY_READ_ONLY');
  assert.equal(s.calls.orderSend, 1);
});

test("orders carry exact decimals and the caller's request id", async () => {
  await new TradeLockerService(account).order({ symbol: 'eurusd', side: 'buy', type: 'limit', quantity: '1000.5', price: '1.00001', stopLoss: '0.00001', clientRequestId: 'my-request-1' });
  const o = s.last;
  assert.deepEqual([o.getSymbolId(), o.getSide(), o.getType(), o.getQuantity().getValue(), o.getPrice().getValue(), o.getStopLoss().getValue(), o.getClientRequestId()],
    ['7', 'buy', 'limit', '1000.5', '1.00001', '0.00001', 'my-request-1']);
  assert.equal(o.hasTakeProfit(), false);
});

test('bad orders are refused before anything is sent', async () => {
  const service = new TradeLockerService(account), sugar = new TradeLockerSugar(service);
  const good = { symbol: 'EURUSD', side: 'buy', type: 'market', quantity: '1' };
  await assert.rejects(service.order({ ...good, side: 'long' }), TypeError);
  await assert.rejects(service.order({ ...good, type: 'iceberg' }), TypeError);
  await assert.rejects(service.order({ ...good, type: 'limit' }), TypeError);
  for (const quantity of ['0', '0.00', '-1']) await assert.rejects(service.order({ ...good, quantity }), RangeError);
  for (const quantity of [1, 0.1, 1n, '', '1e3', '1,5', ' 1', '+1', 'NaN', undefined, null]) await assert.rejects(service.order({ ...good, quantity }), TypeError);
  await assert.rejects(service.order({ ...good, type: 'limit', price: 1.1 }), TypeError);
  await assert.rejects(service.order({ ...good, stoploss: '1.0' }), TypeError);
  await assert.rejects(service.order({ ...good, clientRequestId: 'short' }), TypeError);
  await assert.rejects(service.order({ ...good, clientRequestId: 'has spaces' }), TypeError);
  assert.equal((await caught(service.order({ ...good, symbol: 'NOPE' }))).code, 'SYMBOL_NOT_FOUND');
  await assert.rejects(sugar.buyMarket('EURUSD', '1', { stopLoss: '1.0' }), TypeError);
  await assert.rejects(sugar.buyLimit('EURUSD', '1', undefined), TypeError);
  await assert.rejects(sugar.close('p1', ''), TypeError);
  await assert.rejects(sugar.close('p1', 5), TypeError);
  await assert.rejects(sugar.close(''), TypeError);
  await assert.rejects(sugar.protect('p1', {}), TypeError);
  await assert.rejects(sugar.protect('p1', '1.0'), TypeError);
  await assert.rejects(account.orderSend({ ...tradeCalls.orderSend, quantity: 1000 }), TypeError);
  await assert.rejects(account.orderModify({ orderId: 'o1', stopLoss: { value: '1', clear: true } }), TypeError);
  await assert.rejects(account.orderModify({ orderId: 'o1', stopLoss: '1.0' }), TypeError);
  await assert.rejects(account.orderCancel({ orderId: 12345 }), TypeError);
  assert.deepEqual(s.calls, {});
});

test('protect, clear and close send what was asked', async () => {
  const sugar = new TradeLockerSugar(account);
  await sugar.protect('p1', { stopLoss: '1.05' });
  assert.equal(s.last.getStopLoss().getValue().getValue(), '1.05');
  assert.equal(s.last.hasTakeProfit(), false);
  await account.positionModify({ positionId: 'p1', takeProfit: { clear: true } });
  assert.equal(s.last.getTakeProfit().getClear(), true);
  assert.equal(s.last.hasStopLoss(), false);
  await sugar.close('p1', '500');
  assert.equal(s.last.getQuantity().getValue(), '500');
  await sugar.sellStop('EURUSD', '10', '1.02', { takeProfit: '1.01', clientRequestId: 'request-42' });
  assert.deepEqual([s.last.getSide(), s.last.getType(), s.last.getTakeProfit().getValue(), s.last.getClientRequestId()], ['sell', 'stop', '1.01', 'request-42']);
});

test('close without units sends the quantity of the position as it is', async () => {
  const sugar = new TradeLockerSugar(account);
  await sugar.close('p2', undefined, { clientRequestId: 'close-it-1' });
  assert.deepEqual([s.last.getPositionId(), s.last.getQuantity().getValue(), s.last.getClientRequestId()], ['p2', '600.50', 'close-it-1']);
  assert.equal(s.calls.positionClose, 1);
  const e = await caught(sugar.close('nope'));
  assert.equal(e.code, 'POSITION_NOT_FOUND');
  assert.ok(!(e instanceof TradeOutcomeUnknownError));
  assert.equal(s.calls.positionClose, 1);
  await assert.rejects(account.positionClose({ positionId: 'p1' }), TypeError);
  assert.equal(s.calls.positionClose, 1);
});

test('clearProtection removes what was asked and nothing else', async () => {
  const sugar = new TradeLockerSugar(account);
  await sugar.clearProtection('p1');
  assert.equal(s.last.getStopLoss().getClear(), true);
  assert.equal(s.last.getTakeProfit().getClear(), true);
  await sugar.clearProtection('p1', true, false);
  assert.equal(s.last.getStopLoss().getClear(), true);
  assert.equal(s.last.hasTakeProfit(), false);
  await sugar.clearProtection('p1', false, true);
  assert.equal(s.last.hasStopLoss(), false);
  await assert.rejects(sugar.clearProtection('p1', false, false), TypeError);
  await assert.rejects(sugar.clearProtection('p1', { stopLoss: true }), TypeError);
  await assert.rejects(sugar.clearProtection(''), TypeError);
  assert.equal(s.calls.positionModify, 3);
});

test('a refused trade is a command, an empty answer is an unknown outcome', async () => {
  s.rejectTrades = true;
  const c = await account.orderSend(tradeCalls.orderSend);
  assert.deepEqual([c.state, c.errorCode], ['REJECTED', 'NOT_ENOUGH_MONEY']);
  s.emptyCommand = true;
  const e = await caught(account.orderSend({ ...tradeCalls.orderSend, clientRequestId: 'empty-one' }));
  assert.ok(e instanceof TradeOutcomeUnknownError);
  assert.equal(e.clientRequestId, 'empty-one');
  assert.equal(s.calls.orderSend, 2);
});

test('prices, quantities and ids that make no sense are refused before anything is sent', async () => {
  const service = new TradeLockerService(account), sugar = new TradeLockerSugar(service);
  await assert.rejects(service.order({ symbol: 'EURUSD', side: 'buy', type: 'market', quantity: '1', price: '1.1' }), TypeError);
  await assert.rejects(account.orderSend({ ...tradeCalls.orderSend, price: '1.1' }), TypeError);
  for (const bad of ['0', '0.00', '-1']) {
    await assert.rejects(sugar.buyLimit('EURUSD', '1', bad), RangeError);
    await assert.rejects(sugar.buyLimit('EURUSD', '1', '1', { stopLoss: bad }), RangeError);
    await assert.rejects(sugar.buyLimit('EURUSD', '1', '1', { takeProfit: bad }), RangeError);
    await assert.rejects(sugar.close('p1', bad), RangeError);
    await assert.rejects(sugar.protect('p1', { stopLoss: bad }), RangeError);
    await assert.rejects(account.orderSend({ ...tradeCalls.orderSend, quantity: bad }), RangeError);
    await assert.rejects(account.orderModify({ orderId: 'o1', price: bad }), RangeError);
  }
  for (const id of ['', '  ', undefined, null]) {
    await assert.rejects(sugar.close(id), TypeError);
    await assert.rejects(sugar.protect(id, { stopLoss: '1' }), TypeError);
    await assert.rejects(account.orderCancel({ orderId: id }), TypeError);
    await assert.rejects(account.orderModify({ orderId: id, price: '1' }), TypeError);
    await assert.rejects(account.quote(id), TypeError);
    await assert.rejects(account.connect(id), TypeError);
  }
  assert.deepEqual(s.calls, {});
  assert.equal(s.connectCalls, 0);
});

test('closeAll reports every position, also refused ones', async () => {
  const sugar = new TradeLockerSugar(account);
  const done = await sugar.closeAll();
  assert.deepEqual(done.map((r) => [r.positionId, r.attempted, r.command.state]), [['p1', true, 'SUBMITTED'], ['p2', true, 'SUBMITTED']]);
  assert.deepEqual(done.map((r) => r.clientRequestId), s.sent.map((x) => x.request.getClientRequestId()));
  assert.equal(s.last.getQuantity().getValue(), '600.50');
  s.sent = []; s.rejectTrades = true;
  assert.deepEqual((await sugar.closeAll()).map((r) => r.command.state), ['REJECTED', 'REJECTED']);
  assert.equal(s.sent.length, 2);
  s.sent = []; s.rejectTrades = false; s.failOnlyNth = 1; s.sendFailure = grpc.status.PERMISSION_DENIED; s.sendDetail = 'INSUFFICIENT_FUNDS: top up';
  const [refused, second] = await sugar.closeAll();
  assert.equal(refused.error.code, 'INSUFFICIENT_FUNDS');
  assert.equal(second.command.state, 'SUBMITTED');
});

test('closeAll stops after an unknown outcome and keeps the earlier results', async () => {
  const sugar = new TradeLockerSugar(account);
  s.positions = () => [['p1', '7'], ['p2', '7'], ['p3', '7']];
  s.failOnlyNth = 2; s.sendFailure = grpc.status.UNAVAILABLE;
  const lost = await sugar.closeAll();
  assert.deepEqual(lost.map((r) => r.attempted), [true, true, false]);
  assert.equal(lost[0].command.state, 'SUBMITTED');
  assert.ok(lost[1].error instanceof TradeOutcomeUnknownError);
  assert.equal(lost[1].error.clientRequestId, lost[1].clientRequestId);
  assert.equal(s.sent.length, 2);
  s.sent = []; s.sendFailure = null; s.tradeState = 'EXECUTION_UNKNOWN';
  assert.deepEqual((await sugar.closeAll()).map((r) => r.attempted), [true, false, false]);
  assert.equal(s.sent.length, 1);
});

test('history and bars of the service layer ask for up to 1000', async () => {
  const service = new TradeLockerService(account);
  await service.history(new Date(5), 9007199254740993n);
  assert.deepEqual([s.history.getFromMs(), s.history.getToMs(), s.history.getLimit()], ['5', '9007199254740993', 1000]);
  await service.bars('EURUSD', 'M1', '1', '2', 10);
  assert.deepEqual([s.bars.getSymbolId(), s.bars.getLimit()], ['7', 10]);
});

// ---------------------------------------------------------------- streams

test('a stream reconnects when the service is briefly away and tells the caller', async () => {
  s.failStreams = 1;
  const seen = [], reconnects = [];
  for await (const e of account.onQuotes(['7'], { onReconnect: (r) => reconnects.push(r) })) {
    assert.equal(e.quote.symbolId, '7');
    assert.equal(e.sequence, '9007199254740993');
    seen.push(e);
    if (seen.length === 2) break;
  }
  assert.equal(s.streamCalls, 2);
  assert.equal(reconnects.length, 1);
  assert.equal(reconnects[0].attempt, 1);
  assert.equal(reconnects[0].waitMs, 500);
  assert.equal(reconnects[0].cause.code, 'SERVICE_STARTING');
});

test('a stream the service ends normally is subscribed again and the caller is told', async () => {
  const codes = [];
  let n = 0;
  for await (const _ of account.onQuotes(['7'], { onReconnect: (r) => codes.push([r.cause.code, r.waitMs]) })) if (++n === 3) break;
  assert.equal(s.streamCalls, 3);
  assert.deepEqual(codes, [['STREAM_ENDED', 500], ['STREAM_ENDED', 500]]);
});

test('a caller can stop a stream while it waits to subscribe again', async () => {
  const abort = new AbortController();
  let n = 0;
  for await (const _ of account.onQuotes(['7'], { signal: abort.signal, onReconnect: () => setTimeout(() => abort.abort(), 20) })) n++;
  assert.equal(n, 1);
  assert.equal(s.streamCalls, 1);
});

test('quote streams take 1 to 20 symbols', () => {
  for (const bad of [[], Array.from({ length: 21 }, (_, i) => `s${i}`), [''], [7], 'EURUSD']) assert.throws(() => account.onQuotes(bad), TypeError);
  account.onQuotes(Array.from({ length: 20 }, (_, i) => `s${i}`));
  assert.equal(s.streamCalls, 0);
});

test('a stream is subscribed again after transport errors, overload and resynchronise codes', async () => {
  const f = (code, details) => ({ code: grpc.status[code], details });
  s.streamFailures = [f('INTERNAL', 'stream reset'), f('UNKNOWN', 'x'), f('CANCELLED', 'x'), f('RESOURCE_EXHAUSTED', 'too slow; reconnect'), f('RESOURCE_EXHAUSTED', 'AUTHORITY_BUSY: wait'),
    f('FAILED_PRECONDITION', 'RATE_LIMITED'), f('FAILED_PRECONDITION', 'ACCOUNT_RESYNCHRONIZATION_REQUIRED'), f('FAILED_PRECONDITION', 'TRADE_HISTORY_OVERFLOW_RESYNCHRONIZE')];
  const total = s.streamFailures.length;
  const told = [];
  let n = 0;
  for await (const _ of account.onQuotes(['7'], { onReconnect: (r) => told.push(r) })) if (++n === total + 1) break;
  assert.equal(s.streamCalls, total + 1);
  assert.deepEqual(told.map((r) => r.waitMs), Array(total).fill(500), 'an event resets the wait');
  assert.ok(told.every((r) => r.stream === 'OnQuotes' && r.attempt === 1));
});

test('a stream ends on every other reason', async () => {
  for (const [code, details] of [['FAILED_PRECONDITION', 'REAUTHENTICATION_REQUIRED'], ['NOT_FOUND', 'TERMINAL_INSTANCE_NOT_FOUND: gone'], ['INTERNAL', 'SOME_REASON: x'], ['UNAUTHENTICATED', 'API_KEY_INVALID: x']]) {
    s.streamCalls = 0; s.streamFailures = [{ code: grpc.status[code], details }];
    const e = await caught((async () => { for await (const _ of account.onQuotes(['7'])); })());
    assert.equal(e.code, details.split(':')[0]);
    assert.equal(s.streamCalls, 1);
  }
});

test('an error in the reconnect callback does not end the stream', async () => {
  let n = 0;
  for await (const _ of account.onQuotes(['7'], { onReconnect: () => { throw new Error('mine'); } })) if (++n === 2) break;
  for await (const _ of account.onQuotes(['7'], { onReconnect: async () => { throw new Error('mine'); } })) if (++n === 4) break;
  assert.equal(n, 4);
});

test('a silent stream is dropped and subscribed again', async () => {
  const quick = new TradeLockerAccount({ apiKey: 'key-1', grpcServer: `http://127.0.0.1:${fake.port}`, streamSilenceMs: 150 });
  try {
    s.silentStream = true;
    const told = [];
    let n = 0;
    for await (const _ of quick.onQuotes(['7'], { onReconnect: (r) => { told.push([r.cause.code, r.attempt, r.waitMs]); if (r.attempt === 2) s.silentStream = false; } })) if (++n === 1) break;
    assert.deepEqual(told, [['STREAM_SILENT', 1, 500], ['STREAM_SILENT', 2, 1000]], 'the wait grows until an event arrives');
    // a slow caller is not a silent service
    let slow = 0;
    const again = [];
    for await (const _ of quick.onAccount({ onReconnect: (r) => again.push(r) })) { await sleep(300); if (++slow === 1) break; }
    assert.deepEqual(again, []);
  } finally { quick.close(); }
});

test('a cancelled stream ends quietly even while the link breaks', async () => {
  for (let i = 0; i < 20; i++) {
    const f = await startFake();
    const stop = new AbortController();
    const end = (async () => { for await (const _ of f.account.onAccount({ signal: stop.signal })); })();
    await sleep(15);
    f.server.forceShutdown();
    stop.abort();
    await end;
    f.account.close();
  }
});

test('a stream stops on a real error', async () => {
  const e = await caught((async () => { for await (const _ of account.onTrade()) assert.fail('no event expected'); })());
  assert.equal(e.code, 'INSUFFICIENT_FUNDS');
});

test('leaving the loop, aborting or closing ends the stream on the server', async () => {
  for await (const _ of account.onAccount()) break;
  await until(() => s.streamsEnded === 1);
  const abort = new AbortController();
  for await (const _ of account.onAccount({ signal: abort.signal })) setTimeout(() => abort.abort(), 20);
  await until(() => s.streamsEnded === 2);
  for await (const _ of account.onAccount()) setTimeout(() => account.close(), 20);
  await until(() => s.streamsEnded === 3);
  assert.equal((await caught(account.accountSummary())).code, 'CLIENT_CLOSED');
});
