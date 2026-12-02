// Runs against an in-process gRPC server. No network.
const { test, beforeEach, afterEach } = require('node:test');
const util = require('node:util');
const assert = require('node:assert');
const grpc = require('@grpc/grpc-js');
const { TradeLockerAccount, TradeLockerService, TradeLockerSugar, ApiException, TradeOutcomeUnknownError, commandToPlain } = require('../src/index.js');
const { startFake, tradeCalls } = require('./fake.js');

let fake, s, account;
beforeEach(async () => { fake = await startFake(); s = fake.s; account = fake.account; });
afterEach(() => fake.stop());

async function caught(promise) {
  try { await promise; } catch (e) { return e; }
  assert.fail('expected an error');
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** An answer that waits until the test says so. */
function gate() { let open; const wait = new Promise((resolve) => { open = resolve; }); return { wait, open }; }
async function until(condition) { for (let i = 0; i < 1000 && !condition(); i++) await sleep(10); assert.ok(condition()); }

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
  await account.accountSummary(); // the link is there
  s.hangTrades = true; account.callTimeoutMs = 2000;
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
  const command = await new TradeLockerService(account).resolveOutcome(e, { timeoutMs: 5000 });
  assert.equal(command.state, 'EXECUTION_UNKNOWN');
  assert.ok(s.getCommandCalls >= 3);
  assert.equal(s.calls.orderSend, 1);
});

test('a command the service does not know resolves to undefined, but not at the first answer', async () => {
  s.sendFailure = grpc.status.UNAVAILABLE; s.missingCommand = true;
  const e = await caught(new TradeLockerSugar(account).buyMarket('EURUSD', '1'));
  assert.equal(await new TradeLockerService(account).resolveOutcome(e, { noRecordMs: 600 }), undefined);
  assert.ok(s.getCommandCalls >= 2, 'one answer is not enough');
  assert.equal(s.calls.orderSend, 1);
});

test('only the text "Command not found." means no record', async () => {
  s.sendFailure = grpc.status.UNAVAILABLE;
  s.commandAnswers = [{ code: grpc.status.NOT_FOUND, details: 'TERMINAL_INSTANCE_NOT_FOUND: gone' }];
  const e = await caught(new TradeLockerSugar(account).buyMarket('EURUSD', '1'));
  const refused = await caught(new TradeLockerService(account).resolveOutcome(e));
  assert.ok(refused instanceof TradeOutcomeUnknownError);
  assert.equal(refused.cause.code, 'TERMINAL_INSTANCE_NOT_FOUND');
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
  assert.equal((await service.waitForResult({ operation: 'OrderSend', clientRequestId: c.clientRequestId }, { timeoutMs: 4000 })).state, 'SUBMITTED');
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
  s.commandPositionId = ''; s.commandConfirmed = 'p9'; s.openedCalls = 0; // the confirmed position is proof too
  assert.equal((await sugar.buyMarketAndWait('EURUSD', '1000')).position.id, 'p9');
});

test('buyMarketAndWait never loses a trade', async () => {
  const sugar = new TradeLockerSugar(account);
  s.positions = (n) => (n === 1 ? [] : { code: grpc.status.FAILED_PRECONDITION, details: 'REAUTHENTICATION_REQUIRED' });
  const r = await sugar.buyMarketAndWait('EURUSD', '1');
  assert.equal(r.command.state, 'COMPLETED');
  assert.equal(r.positionsError.code, 'REAUTHENTICATION_REQUIRED');
  s.openedCalls = 0; s.commandState = 'REJECTED';
  assert.deepEqual(Object.keys(await sugar.sellMarketAndWait('EURUSD', '1')), ['command', 'candidates', 'olderChanged']);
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
  s.symbolsGate = gate();
  const sugar = new TradeLockerSugar(account);
  const order = sugar.buyMarket('EURUSD', '1');
  const closing = sugar.close('p1');
  await until(() => s.symbolsCalls === 1);
  await account.connect('43');
  s.symbolsGate.open();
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
  await sugar.close('p2', 'all', { clientRequestId: 'close-it-1' });
  for (const bad of [undefined, null]) await assert.rejects(sugar.close('p2', bad, {}), TypeError);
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
  for await (const _ of account.onQuotes(['7'], { signal: abort.signal, onReconnect: () => setImmediate(() => abort.abort()) })) n++;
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
  const quick = new TradeLockerAccount({ apiKey: 'key-1', grpcServer: `http://127.0.0.1:${fake.port}`, streamSilenceMs: 2000 });
  try {
    s.silentStream = true;
    const told = [];
    let n = 0;
    for await (const _ of quick.onQuotes(['7'], { onReconnect: (r) => { told.push([r.cause.code, r.attempt, r.waitMs]); if (r.attempt === 2) s.silentStream = false; } })) if (++n === 1) break;
    assert.deepEqual(told, [['STREAM_SILENT', 1, 500], ['STREAM_SILENT', 2, 1000]], 'the wait grows until an event arrives');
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
  for await (const _ of account.onAccount({ signal: abort.signal })) setImmediate(() => abort.abort());
  await until(() => s.streamsEnded === 2);
  for await (const _ of account.onAccount()) setImmediate(() => account.close());
  await until(() => s.streamsEnded === 3);
  assert.equal((await caught(account.accountSummary())).code, 'CLIENT_CLOSED');
});

// ---------------------------------------------------------------- one Connect, one symbol list

const GUID = '11111111-2222-3333-4444-555555555555';
async function fixed() {
  const own = new TradeLockerAccount({ apiKey: 'secret-key-1', grpcServer: `http://127.0.0.1:${fake.port}`, id: GUID });
  await own.connect('42', 'grant-1');
  return own;
}

test('the same connection id on another account gets the symbol list of that account', async () => {
  const own = await fixed();
  const sugar = new TradeLockerSugar(own);
  await sugar.buyMarket('EURUSD', '1');
  await own.disconnect();
  await own.connect('43');
  await sugar.buyMarket('EURUSD', '1');
  assert.deepEqual(s.sent.map((x) => [x.id, x.request.getSymbolId()]), [[GUID, '7'], [GUID, '41']]);
  await own.connect('42'); // without a disconnect
  await sugar.buyMarket('EURUSD', '1');
  assert.equal(s.last.getSymbolId(), '7');
  own.close();
});

test('a list that was read before a Connect finished is not used after it', async () => {
  const own = await fixed();
  const service = new TradeLockerService(own);
  s.symbolsGate = gate();
  const first = service.symbol('EURUSD');
  await until(() => s.symbolsCalls === 1);
  await own.connect('42');
  s.symbolsGate.open();
  assert.equal((await first).id, '7');
  s.accountOf[GUID] = '43';
  assert.equal((await service.symbol('EURUSD')).id, '41');
  own.close();
});

test('a helper that was started before a Disconnect does not go on under the reused id', async () => {
  const own = await fixed();
  const sugar = new TradeLockerSugar(own);
  s.symbolsGate = gate();
  const work = [sugar.buyMarket('EURUSD', '1'), sugar.buyLimit('EURUSD', '1', '1')].map(caught);
  await until(() => s.symbolsCalls === 2);
  await own.disconnect();
  await own.connect('43');
  s.symbolsGate.open();
  for (const e of await Promise.all(work)) {
    assert.equal(e.code, 'CONNECTION_CHANGED');
    assert.equal(e.nothingSent, true);
    assert.ok(e.clientRequestId && !(e instanceof TradeOutcomeUnknownError));
  }
  assert.deepEqual(s.calls, {});
  own.close();
});

test('a stream that was started before a Disconnect ends with a clear error', async () => {
  const own = await fixed();
  const stream = own.onAccount();
  await stream.next();
  const waiting = caught(stream.next());
  await own.connect('42'); // the same connection again: the stream goes on
  await sleep(50);
  assert.equal(s.streamsEnded, 0);
  await own.disconnect();
  await own.connect('43');
  assert.equal((await waiting).code, 'CONNECTION_CHANGED');
  assert.deepEqual(await stream.next(), { done: true, value: undefined });
  own.close();
});

// ---------------------------------------------------------------- where a trade was sent

test('one request id on two connections is never guessed', async () => {
  await signIn();
  const first = account.id;
  const service = new TradeLockerService(account);
  const c1 = await account.orderSend({ ...tradeCalls.orderSend, clientRequestId: 'signal-0001' });
  const ref = { operation: 'OrderSend', clientRequestId: 'signal-0001' };
  await account.connect('43');
  await service.waitForResult(ref);
  assert.deepEqual(s.commandIds, [first], 'the only connection it was sent on, not the current one');
  const second = account.id;
  const c2 = await account.orderSend({ ...tradeCalls.orderSend, clientRequestId: 'signal-0001' });
  s.commandIds = [];
  for (const f of ['waitForResult', 'resolveOutcome']) assert.equal((await caught(service[f](ref))).code, 'AMBIGUOUS_REQUEST_ID');
  assert.deepEqual(s.commandIds, []);
  await service.waitForResult(c1);
  await service.waitForResult(c2);
  await service.waitForResult({ ...ref, connectionId: first });
  assert.deepEqual(s.commandIds, [first, second, first]);
});

// ---------------------------------------------------------------- stopping wins

const stopper = () => new AbortController();

test('stopping waitForResult throws and keeps the command', async () => {
  const service = new TradeLockerService(account);
  const c = await account.orderSend(tradeCalls.orderSend);
  // after the first answer
  let stop = stopper();
  s.commandState = 'DISPATCHING'; s.onGetCommand = () => { if (s.getCommandCalls === 2) stop.abort(); };
  const e = await caught(service.waitForResult(c, { signal: stop.signal }));
  assert.ok(e instanceof TradeOutcomeUnknownError);
  assert.equal(e.clientRequestId, c.clientRequestId);
  assert.equal(e.command.state, 'DISPATCHING');
  // before the first answer: the command it was asked about is all that is known
  stop = stopper(); s.hangCommands = true; s.onGetCommand = () => stop.abort();
  const e1 = await caught(service.waitForResult(c, { signal: stop.signal }));
  assert.ok(e1 instanceof TradeOutcomeUnknownError);
  assert.equal(e1.command, c);
  s.hangCommands = false;
  // also when the answer arrives together with the stop
  stop = stopper();
  s.commandState = 'COMPLETED'; s.onGetCommand = () => stop.abort();
  const e2 = await caught(service.waitForResult(c, { signal: stop.signal }));
  assert.ok(e2 instanceof TradeOutcomeUnknownError);
  const done = { ...c, state: 'COMPLETED' };
  assert.equal((await caught(service.waitForResult(done, { signal: stop.signal }))).command, done);
});

test('stopping resolveOutcome throws the original error', async () => {
  s.sendFailure = grpc.status.UNAVAILABLE;
  const service = new TradeLockerService(account);
  const e = await caught(account.orderSend(tradeCalls.orderSend));
  // before the first answer: no command is known yet
  let stop = stopper();
  s.hangCommands = true; s.onGetCommand = () => stop.abort();
  assert.equal(await caught(service.resolveOutcome(e, { signal: stop.signal })), e);
  assert.equal(e.command, undefined);
  // together with an answer, also "no record", also the one that would be believed
  s.hangCommands = false;
  for (const missing of [true, false]) {
    stop = stopper(); s.missingCommand = missing; s.commandState = 'COMPLETED';
    assert.equal(await caught(service.resolveOutcome(e, { signal: stop.signal, noRecordMs: 1 })), e, `missing ${missing}`);
  }
  // after the first answer
  stop = stopper(); s.commandState = 'DISPATCHING'; s.getCommandCalls = 0; s.onGetCommand = () => { if (s.getCommandCalls === 2) stop.abort(); };
  assert.equal(await caught(service.resolveOutcome(e, { signal: stop.signal })), e);
  assert.equal(e.command.state, 'DISPATCHING');
});

test('a stop at any moment never looks like a normal answer', async () => {
  const service = new TradeLockerService(account);
  s.sendFailure = grpc.status.UNAVAILABLE;
  const lost = await caught(account.orderSend(tradeCalls.orderSend));
  const ref = { operation: 'OrderSend', clientRequestId: lost.clientRequestId, connectionId: 'x' };
  let stops = 0;
  for (const kind of ['DISPATCHING', 'COMPLETED', 'no record', 'unavailable']) {
    s.missingCommand = kind === 'no record';
    s.commandAnswers = kind === 'unavailable' ? Array(5000).fill({ code: grpc.status.UNAVAILABLE, details: 'down' }) : [];
    s.commandState = kind === 'COMPLETED' ? 'COMPLETED' : 'DISPATCHING';
    await Promise.all(Array.from({ length: 120 }, async (_, i) => {
      const stop = stopper();
      setTimeout(() => stop.abort(), (i * 5) % 600);
      try {
        await (i % 2 ? service.resolveOutcome(lost, { signal: stop.signal, noRecordMs: 300, timeoutMs: 500 }) : service.waitForResult(ref, { signal: stop.signal, timeoutMs: 500 }));
        assert.equal(stop.signal.aborted, false, `${kind} ${i}: a normal answer after the stop`);
      } catch (e) {
        if (!(e instanceof ApiException)) throw e;
        if (stop.signal.aborted) { stops++; assert.ok(e instanceof TradeOutcomeUnknownError, `${kind} ${i}: ${e.code}`); }
      }
    }));
  }
  assert.ok(stops > 20, 'some were really stopped');
});

test('stopping buyMarketAndWait never ends in a normal return', async () => {
  const sugar = new TradeLockerSugar(account);
  s.positions = () => [];
  // while it waits for the result
  let stop = stopper();
  s.commandState = 'DISPATCHING'; s.onGetCommand = () => { if (s.getCommandCalls === 2) stop.abort(); };
  let e = await caught(sugar.buyMarketAndWait('EURUSD', '1', { signal: stop.signal, clientRequestId: 'stopped-1' }));
  assert.ok(e instanceof TradeOutcomeUnknownError);
  assert.deepEqual([e.clientRequestId, e.command.state], ['stopped-1', 'DISPATCHING']);
  // while it looks for the position
  stop = stopper(); s.onGetCommand = undefined; s.openedCalls = 0;
  s.commandState = 'COMPLETED'; s.onOpened = (n) => { if (n === 2) setTimeout(() => stop.abort(), 50); };
  e = await caught(sugar.buyMarketAndWait('EURUSD', '1', { signal: stop.signal }));
  assert.ok(e instanceof TradeOutcomeUnknownError);
  assert.equal(e.command.state, 'COMPLETED');
  // together with the answer of the positions
  stop = stopper(); s.onOpened = undefined;
  s.openedCalls = 0; s.positions = (n) => { if (n === 2) stop.abort(); return n === 1 ? [] : [['p9', '7']]; };
  e = await caught(sugar.buyMarketAndWait('EURUSD', '1', { signal: stop.signal }));
  assert.ok(e instanceof TradeOutcomeUnknownError);
  // while the order is on its way
  stop = stopper(); s.openedCalls = 0; s.positions = () => []; s.hangTrades = true; s.onTradeCall = () => stop.abort();
  e = await caught(sugar.buyMarketAndWait('EURUSD', '1', { signal: stop.signal }));
  assert.ok(e instanceof TradeOutcomeUnknownError);
  assert.equal(s.calls.orderSend, 4);
  // before the order: nothing was sent
  stop = stopper(); s.onOpened = () => stop.abort();
  e = await caught(sugar.buyMarketAndWait('EURUSD', '1', { signal: stop.signal }));
  assert.ok(!(e instanceof TradeOutcomeUnknownError));
  assert.equal(e.code, 'CANCELLED');
  assert.equal(s.calls.orderSend, 4);
});

test('stopping closeAll throws with the results so far', async () => {
  const sugar = new TradeLockerSugar(account);
  s.positions = () => [['p1', '7'], ['p2', '7'], ['p3', '7']];
  // between two closes
  let stop = stopper(); s.onTradeCall = () => { if (s.sent.length === 2) stop.abort(); };
  let e = await caught(sugar.closeAll(undefined, { signal: stop.signal }));
  assert.ok(e instanceof TradeOutcomeUnknownError);
  assert.deepEqual(e.results.map((r) => r.attempted), [true, true, false]);
  assert.equal(e.results[0].command.state, 'SUBMITTED');
  assert.equal(s.sent.length, 2);
  // with the last answer
  stop = stopper(); s.sent = []; s.onTradeCall = () => { if (s.sent.length === 3) queueMicrotask(() => setImmediate(() => stop.abort())); };
  const last = await sugar.closeAll(undefined, { signal: stop.signal }).catch((x) => x);
  assert.equal((last.results ?? last).length, 3);
  // before the first close
  stop = stopper(); s.sent = []; s.onTradeCall = undefined; s.onOpened = () => stop.abort();
  e = await caught(sugar.closeAll(undefined, { signal: stop.signal }));
  assert.ok(!(e instanceof TradeOutcomeUnknownError));
  assert.equal(s.sent.length, 0);
});

test('a loop "trade, wait, trade" sends nothing after a stop', async () => {
  const sugar = new TradeLockerSugar(account);
  const stop = stopper();
  s.onTradeCall = () => { if (s.sent.length === 8) stop.abort(); };
  await caught((async () => { for (;;) { await sugar.closeAll(undefined, { signal: stop.signal }); await sugar.buyMarket('EURUSD', '1', { signal: stop.signal }); await sleep(1); } })());
  await sleep(200);
  assert.equal(s.sent.length, 8, 'the one that was on its way is the last');
});

// ---------------------------------------------------------------- a stop after an unclear answer is "unknown", never "stopped" (no timers)

const OPEN_STATES = ['ACCEPTED', 'DISPATCHING', 'SUBMITTED', 'EXECUTION_UNKNOWN', 99];
const REFUSED_CLOSE = { code: grpc.status.PERMISSION_DENIED, details: 'INSUFFICIENT_FUNDS: top up' };
const LOST_CLOSE = { code: grpc.status.UNAVAILABLE, details: 'lost' };

/** Runs closeAll over p1..p3 with these answers. `at(n, where, stop)` is called before ('leaves'), at the service ('server') and after ('answered') close n. */
async function closing(answers, at, kind = 'signal') {
  const f = await startFake();
  const stop = new AbortController();
  f.s.positions = () => [['p1', '7'], ['p2', '7'], ['p3', '7']];
  f.s.tradeStates = [...answers];
  const end = () => (kind === 'signal' ? stop.abort() : f.account.close());
  const send = f.account.positionClose.bind(f.account);
  let n = 0;
  f.s.onTradeCall = () => { at(f.s.sent.length, 'server', end); };
  f.account.positionClose = async (...x) => {
    const mine = ++n;
    at(mine, 'leaves', end);
    try { return await send(...x); } finally { at(mine, 'answered', end); }
  };
  const result = await new TradeLockerSugar(f.account).closeAll(undefined, { signal: stop.signal }).then((r) => ({ results: r }), (error) => ({ error, results: error.results }));
  const out = { ...result, sent: f.s.sent.map((x) => x.request.getClientRequestId()), stopped: kind === 'signal' ? stop.signal.aborted : undefined };
  f.stop();
  return out;
}
const unknownOf = (r, i, text) => {
  assert.ok(r.error instanceof TradeOutcomeUnknownError, `${text}: ${r.error?.code ?? 'a normal return'}`);
  assert.equal(r.error.code, 'TRADE_OUTCOME_UNKNOWN', text);
  assert.equal(r.error.clientRequestId, r.sent[i], `${text}: the id of the unclear close`);
  assert.ok(r.error.connectionId !== undefined && r.error.operation === 'PositionClose', text);
  assert.deepEqual(r.results.map((x) => x.positionId), ['p1', 'p2', 'p3'], text);
  assert.deepEqual(r.results.filter((x) => x.attempted).map((x) => x.clientRequestId), r.sent, `${text}: all results so far`);
};

test('closeAll: a stop after an unclear answer is unknown and names that close', async () => {
  for (const open of OPEN_STATES) {
    for (const kind of ['signal', 'close']) {
      // after the first answer
      const one = await closing([open], (n, where, end) => { if (n === 1 && where === 'answered') end(); }, kind);
      if (open === 'EXECUTION_UNKNOWN' && kind === 'close') { assert.equal(one.error, undefined); assert.equal(one.results[0].command.state, open); assert.deepEqual(one.results.map((x) => x.attempted), [true, false, false]); } // finished before the account was closed
      else unknownOf(one, 0, `${kind} after ${open}`);
      assert.equal(one.sent.length, 1);
      if (open === 'EXECUTION_UNKNOWN') continue; // it ends there
      // the unclear one is not the last one that was sent
      for (const later of ['COMPLETED', 'REJECTED', REFUSED_CLOSE]) {
        const two = await closing([open, later], (n, where, end) => { if (n === 2 && where === 'answered') end(); }, kind);
        unknownOf(two, 0, `${kind} after ${open} and ${later.details ?? later}`);
        assert.equal(two.sent.length, 2);
        const all = await closing(['COMPLETED', open, later], (n, where, end) => { if (n === 3 && where === 'leaves') end(); }, kind);
        unknownOf(all, 1, `${kind} before the last, after ${open}`);
        assert.equal(all.sent.length, 2);
      }
    }
  }
});

test('closeAll: a stop after the last close', async () => {
  const last = (n, where, end) => { if (n === 3 && where === 'answered') end(); };
  for (const open of OPEN_STATES) {
    unknownOf(await closing(['COMPLETED', 'COMPLETED', open], last), 2, `last ${open}`);
    if (open !== 'EXECUTION_UNKNOWN') unknownOf(await closing([open, 'COMPLETED', 'REJECTED'], last), 0, `first ${open}`);
  }
  unknownOf(await closing(['COMPLETED', 'COMPLETED', LOST_CLOSE], last), 2, 'last lost');
  // without a stop it is a normal return
  const normal = await closing(['SUBMITTED', 'COMPLETED', 'REJECTED'], () => {});
  assert.equal(normal.error, undefined);
  assert.equal(normal.results.length, 3);
});

test('closeAll: a stop after a lost answer keeps the id of the lost close', async () => {
  for (const kind of ['signal', 'close']) {
    const r = await closing(['COMPLETED', LOST_CLOSE], (n, where, end) => { if (n === 2 && where === 'answered') end(); }, kind);
    if (r.error) unknownOf(r, 1, kind);
    const lost = r.results[1].error;
    assert.ok(lost instanceof TradeOutcomeUnknownError);
    assert.equal(lost.clientRequestId, r.sent[1]);
    assert.equal(r.sent.length, 2);
    if (kind === 'signal') assert.ok(r.error, 'the stop is not swallowed');
  }
});

test('closeAll: a stop during a close', async () => {
  for (const first of ['COMPLETED', 'SUBMITTED']) {
    // before it leaves: that close was not sent
    const leaves = await closing([first, 'COMPLETED'], (n, where, end) => { if (n === 2 && where === 'leaves') end(); });
    assert.equal(leaves.sent.length, 1);
    assert.deepEqual(leaves.results.map((x) => x.attempted), [true, false, false]);
    if (first === 'SUBMITTED') unknownOf(leaves, 0, 'before it leaves');
    // at the service, and with its answer on the way: the SDK cannot know whether it arrived
    for (const answer of ['COMPLETED', 'SUBMITTED', 'REJECTED', LOST_CLOSE]) {
      const server = await closing([first, answer], (n, where, end) => { if (n === 2 && where === 'server') end(); });
      assert.equal(server.sent.length, 2);
      unknownOf(server, 1, `at the service, ${answer.details ?? answer}`);
      assert.deepEqual(server.results.map((x) => x.attempted), [true, true, false]);
    }
  }
});

test('closeAll: a stop before the first close is a plain stop, a closed account a plain "client closed"', async () => {
  for (const [kind, code] of [['signal', 'CANCELLED'], ['close', 'CLIENT_CLOSED']]) {
    const r = await closing(['COMPLETED'], (n, where, end) => { if (n === 1 && where === 'leaves') end(); }, kind);
    assert.ok(r.error instanceof ApiException && !(r.error instanceof TradeOutcomeUnknownError), r.error?.code);
    assert.equal(r.error.code, code);
    assert.equal(r.error.nothingSent, true);
    assert.deepEqual(r.sent, []);
    assert.deepEqual(r.results.map((x) => x.attempted), [false, false, false]);
  }
  const before = await caught(new TradeLockerSugar(account).closeAll(undefined, { signal: AbortSignal.abort() }));
  assert.ok(before.code === 'CANCELLED' && !(before instanceof TradeOutcomeUnknownError));
  account.close();
  const closed = await caught(new TradeLockerSugar(account).closeAll());
  assert.ok(closed.code === 'CLIENT_CLOSED' && !(closed instanceof TradeOutcomeUnknownError));
});

test('market helpers: a stop after an unclear answer is unknown with the request id', async () => {
  for (const kind of ['signal', 'close']) {
    for (const answer of [...OPEN_STATES, LOST_CLOSE]) {
      for (const where of ['answered', 'asked', 'server']) {
        const f = await startFake(), stop = new AbortController();
        const end = () => (kind === 'signal' ? stop.abort() : f.account.close());
        f.s.positions = () => []; f.s.tradeStates = [answer]; f.s.commandState = 'DISPATCHING';
        const send = f.account.orderSend.bind(f.account);
        f.account.orderSend = async (...x) => { try { return await send(...x); } finally { if (where === 'answered') end(); } };
        if (where === 'asked') f.s.onGetCommand = end;
        if (where === 'server') f.s.onTradeCall = end;
        const e = await caught(new TradeLockerSugar(f.account).sellMarketAndWait('EURUSD', '1', { signal: stop.signal, clientRequestId: 'unclear-01' }));
        const text = `${kind} ${answer.details ?? answer} ${where}: ${e.code}`;
        assert.ok(e instanceof TradeOutcomeUnknownError, text);
        assert.equal(e.clientRequestId, 'unclear-01', text);
        assert.equal(f.s.sent.length, 1, text);
        f.stop();
      }
    }
    // nothing was sent: a plain stop, a plain "client closed"
    const f = await startFake(), stop = new AbortController();
    f.s.positions = () => { if (kind === 'signal') stop.abort(); else f.account.close(); return []; };
    const e = await caught(new TradeLockerSugar(f.account).buyMarketAndWait('EURUSD', '1', { signal: stop.signal }));
    assert.ok(e instanceof ApiException && !(e instanceof TradeOutcomeUnknownError), e.code);
    assert.equal(e.code, kind === 'signal' ? 'CANCELLED' : 'CLIENT_CLOSED');
    assert.equal(f.s.sent.length, 0);
    f.stop();
  }
});

// ---------------------------------------------------------------- no lost request id

test('closing the account object while a helper waits keeps the request id', async () => {
  const sugar = new TradeLockerSugar(account);
  s.positions = () => []; s.commandState = 'DISPATCHING'; s.onGetCommand = () => { if (s.getCommandCalls === 2) account.close(); };
  const e = await caught(sugar.buyMarketAndWait('EURUSD', '1', { clientRequestId: 'closed-one' }));
  assert.ok(e instanceof TradeOutcomeUnknownError);
  assert.deepEqual([e.clientRequestId, e.command.state], ['closed-one', 'DISPATCHING']);
});

test('closing the account object during closeAll keeps the results', async () => {
  const sugar = new TradeLockerSugar(account);
  s.positions = () => [['p1', '7'], ['p2', '7'], ['p3', '7']];
  s.onTradeCall = () => setImmediate(() => account.close());
  const e = await caught(sugar.closeAll());
  assert.ok(e instanceof TradeOutcomeUnknownError);
  assert.deepEqual(e.results.map((r) => r.attempted), [true, false, false]);
  assert.equal(s.sent.length, 1);
});

test('an internal error while a helper waits keeps the request id', async () => {
  const service = new TradeLockerService(account);
  const c = await account.orderSend(tradeCalls.orderSend);
  account.getCommand = async () => { throw new TypeError('a bug'); };
  const e = await caught(service.waitForResult(c));
  assert.ok(e instanceof TradeOutcomeUnknownError);
  assert.equal(e.clientRequestId, c.clientRequestId);
});

test('an error keeps all its fields on the way to another process', async () => {
  await signIn();
  s.sendFailure = grpc.status.UNAVAILABLE;
  const e = await caught(account.orderSend({ ...tradeCalls.orderSend, clientRequestId: 'travels-1' }));
  e.results = [{ positionId: 'p1', clientRequestId: 'x', connectionId: account.id, attempted: true, error: e }];
  const plain = JSON.parse(JSON.stringify(structuredClone({ ...e.toPlain(), results: undefined })));
  const back = ApiException.fromPlain(plain);
  assert.ok(back instanceof TradeOutcomeUnknownError);
  for (const k of ['message', 'code', 'statusCode', 'clientRequestId', 'connectionId', 'operation', 'orderType']) assert.equal(back[k], e[k], k);
  e.results = [{ positionId: 'p1', clientRequestId: 'x', connectionId: account.id, attempted: true, error: new ApiException('A_B', 'm', 7) }];
  assert.equal(ApiException.fromPlain(e.toPlain()).results[0].error.code, 'A_B');
  assert.equal((await new TradeLockerService(account).resolveOutcome(plain)).state, 'COMPLETED');
  assert.equal(s.commandIds.at(-1), account.id);
  const plainError = ApiException.fromPlain((await caught(account.connect('42', 'wrong'))).toPlain());
  assert.ok(!(plainError instanceof TradeOutcomeUnknownError));
  assert.equal(plainError.code, 'GRANT_NOT_FOUND');
});

// ---------------------------------------------------------------- netting accounts

test('only the position id of the command makes a position this order\'s', async () => {
  const sugar = new TradeLockerSugar(account);
  const run = async (before, after, id, how = 'id') => {
    s.openedCalls = 0; s.positions = (n) => (n === 1 ? before : after);
    s.commandPositionId = how === 'id' ? id : ''; s.commandConfirmed = how === 'confirmed' ? id : '';
    return sugar.buyMarketAndWait('EURUSD', '1000');
  };
  const cases = [ // before, after, position id of the answer -> kind, filled
    [[], [['p9', '7', 'buy', '1000']], 'p9', 'new', '1000'],
    [[], [['p9', '7', 'buy', '1000.0'], ['px', '7', 'buy', '1000']], 'p9', 'new', '1000.0'], // another trade of the same size
    [[], [['p9', '7', 'buy', '400']], 'p9', 'new', '400'],
    [[], [['p9', '7', 'buy', '5000']], 'p9', 'new', undefined], // more than ordered
    [[['p1', '7', 'buy', '10000']], [['p1', '7', 'buy', '11000']], 'p1', 'existing', '1000'],
    [[['p1', '7', 'buy', '10000']], [['p1', '7', 'buy', '11000.5']], 'p1', 'existing', undefined], // more than ordered
    [[['p1', '7', 'buy', '0.1']], [['p1', '7', 'buy', '0.30000000000000001']], 'p1', 'existing', '0.20000000000000001'],
    [[['p1', '7', 'sell', '10000']], [['p1', '7', 'sell', '9000']], 'p1', 'existing', undefined],
    [[['p1', '7', 'sell', '500']], [['p1', '7', 'buy', '500']], 'p1', 'existing', undefined],
    [[['p1', '7', 'sell', '500']], [['p1', '7', 'buy', '700']], 'p1', 'existing', undefined], // turned round
    [[['p1', '7', 'sell', '500']], [['p1', '7', 'sell', '700']], 'p1', 'existing', undefined],
    [[], [['p9', '7', 'sell', '1000']], 'p9', 'new', undefined],
  ];
  for (const how of ['id', 'confirmed']) {
    for (const [before, after, id, kind, filled] of cases) {
      const r = await run(before, after, id, how);
      assert.deepEqual([r.position?.id, r.kind, r.filled], [id, kind, filled], JSON.stringify([how, before, after, id]));
      assert.deepEqual(r.candidates, []);
      assert.equal(!!r.note, filled === undefined);
    }
  }
  // no id: never a position, whatever the size
  for (const after of [[['px', '7', 'buy', '1000']], [['px', '7', 'buy', '5000']], [['px', '7', 'buy', '1000'], ['py', '7', 'sell', '2']]]) {
    const r = await run([], after, '');
    assert.deepEqual([r.position, r.kind, r.filled], [undefined, undefined, undefined]);
    assert.deepEqual(r.candidates.map((p) => p.id), after.map((p) => p[0]));
    assert.match(r.note, /can belong to other trades/);
  }
  const grown = await run([['p1', '7', 'buy', '100']], [['p1', '7', 'buy', '1100']], '');
  assert.deepEqual([grown.position, grown.filled, grown.candidates.map((p) => p.id)], [undefined, undefined, ['p1']]);
  // an order that did nothing
  const nothing = await run([['p1', '7', 'buy', '100']], [['p1', '7', 'buy', '100']], '');
  assert.deepEqual([nothing.position, nothing.candidates, nothing.olderChanged, nothing.note], [undefined, [], [], undefined]);
  // a rejected order never gets a position, not even with an id
  s.commandState = 'REJECTED';
  assert.equal((await run([], [['p9', '7', 'buy', '1000']], 'p9')).position, undefined);
});

test('an older position that is gone, smaller or turned round is reported', async () => {
  const sugar = new TradeLockerSugar(account);
  for (const [before, after, ids] of [
    [[['p1', '7', 'buy', '1000']], [], ['p1']], // closed by the sell
    [[['p1', '7', 'buy', '1000']], [['p1', '7', 'buy', '400']], ['p1']],
    [[['p1', '7', 'buy', '1000']], [['p1', '7', 'sell', '1000']], ['p1']],
    [[['p1', '7', 'buy', '1000'], ['p2', '7', 'buy', '5']], [['p2', '7', 'buy', '5']], ['p1']],
  ]) {
    s.openedCalls = 0; s.positions = (n) => (n === 1 ? before : after);
    const r = await sugar.sellMarketAndWait('EURUSD', '1000');
    assert.equal(r.position, undefined);
    assert.equal(r.filled, undefined);
    assert.deepEqual(r.olderChanged.map((o) => o.before.id), ids);
    assert.equal(r.olderChanged[0].after?.id, after.find((p) => p[0] === ids[0])?.[0]);
    assert.match(r.note, /^An older position changed, cannot tell what this order did/);
  }
});

// ---------------------------------------------------------------- billing

test('an unclear Connect stays listed and the next Connect to that account uses its id again', async () => {
  s.connectFailure = { code: grpc.status.UNAVAILABLE, details: 'lost' };
  const e = await caught(account.connect('42', 'grant-1'));
  assert.deepEqual(account.connectionIds, [e.connectionId]);
  // a refused second try changes nothing: the first may be open
  s.connectFailure = { code: grpc.status.RESOURCE_EXHAUSTED, details: 'AUTHORITY_BUSY: wait' };
  const refused = await caught(account.connect('42', 'grant-1'));
  assert.equal(refused.connectionId, e.connectionId);
  assert.deepEqual(account.connectionIds, [e.connectionId]);
  s.connectFailure = null;
  await account.connect('43', 'grant-1');
  assert.notEqual(s.idOnConnect, e.connectionId, 'another account gets its own id');
  await account.connect('42', 'grant-1');
  assert.equal(s.idOnConnect, e.connectionId);
  assert.equal(account.connectionIds.length, 2);
  await account.connect('42', 'grant-1');
  assert.notEqual(s.idOnConnect, e.connectionId, 'only once');
});

test('a refused Connect adds nothing and removes nothing', async () => {
  const own = await fixed();
  s.connectFailure = { code: grpc.status.ALREADY_EXISTS, details: 'CONNECTION_ID_IN_USE: other account' };
  const e = await caught(own.connect('43'));
  assert.deepEqual([e.code, e.connectionId], ['CONNECTION_ID_IN_USE', GUID]);
  assert.deepEqual(own.connectionIds, [GUID]);
  await caught(account.connect('42', 'grant-1'));
  assert.deepEqual(account.connectionIds, []);
  account.close();
  await caught(account.connect('42', 'grant-1'));
  assert.deepEqual(account.connectionIds, [], 'nothing was sent');
  own.close();
});

test('disconnectAll tries every id and reports what may still be open', async () => {
  await signIn();
  await account.connect('43');
  await account.connect('42');
  const [a, b, c] = account.connectionIds;
  s.disconnectFailures = { [a]: { code: grpc.status.NOT_FOUND, details: 'TERMINAL_INSTANCE_NOT_FOUND: gone' }, [b]: { code: grpc.status.UNAVAILABLE, details: 'down' } };
  assert.deepEqual(await account.disconnectAll(), [b]);
  assert.deepEqual(s.disconnected, [a, b, c]);
  assert.deepEqual(account.connectionIds, [b]);
  s.disconnectFailures = {};
  assert.deepEqual(await account.disconnectAll(), []);
  assert.deepEqual(account.connectionIds, []);
});

test('disconnectAll also closes a connection that is just being opened', async () => {
  s.connectGate = gate();
  const connecting = account.connect('42', 'grant-1');
  await until(() => s.connectCalls === 1);
  const closing = account.disconnectAll();
  await sleep(50);
  assert.deepEqual(s.disconnected, [], 'it waits for the Connect');
  s.connectGate.open();
  assert.deepEqual(await closing, []);
  await connecting;
  assert.deepEqual(s.disconnected, [account.id]);
  // and does not wait for ever
  s.connectGate = gate();
  const slow = caught(account.connect('42', 'grant-1', { timeoutMs: 8000 }));
  await until(() => s.connectCalls === 2);
  await account.disconnectAll({ timeoutMs: 2000 });
  assert.equal(s.disconnected.at(-1), s.idOnConnect);
  s.connectGate.open();
  await slow.catch(() => {});
});

test('a Connect that is stopped while the service works on it is closed, not left open', async () => {
  s.openIds = new Set();
  for (const round of [1, 2]) {
    s.connectGate = gate();
    const stop = new AbortController();
    const connecting = caught(account.connect('42', 'grant-1', { signal: stop.signal }));
    await until(() => s.connectCalls === round);
    stop.abort();
    const e = await connecting; // the stop is not delayed: the service has not answered
    assert.equal(e.code, 'CANCELLED');
    assert.equal(e.nothingSent, false);
    assert.equal(e.connectionId, s.idOnConnect);
    const before = account.id;
    const closing = account.disconnectAll();
    if (round === 2) await sleep(300);
    assert.ok(!s.connectCancelled, 'a Connect that was sent is not cancelled');
    s.connectGate.open(); // only now the service opens it
    assert.deepEqual(await closing, []);
    assert.equal(s.disconnected.length, round);
    assert.equal(s.openIds.size, 0, 'the connection that was opened later is still open');
    assert.deepEqual(account.connectionIds, []);
    assert.equal(account.id, before, 'a stopped Connect does not change the current connection');
  }
  const stopped = await caught(account.connect('42', 'grant-1', { signal: AbortSignal.abort() }));
  assert.equal(stopped.nothingSent, true);
  assert.deepEqual(account.connectionIds, []);
});

test('"not found" is not believed while an unclear Connect may still be opening', async () => {
  s.openIds = new Set(); s.connectGate = gate();
  await account.accountSummary(); // the link is there
  const e = await caught(account.connect('42', 'grant-1', { timeoutMs: 1500 }));
  assert.equal(e.code, 'DEADLINE_EXCEEDED');
  assert.equal(s.connectCalls, 1);
  assert.deepEqual(account.connectionIds, [e.connectionId]);
  const closing = account.disconnectAll();
  await until(() => s.disconnected.length >= 2); // "not found" was answered at least once and not believed
  s.connectGate.open(); // only now the service opens it
  assert.deepEqual(await closing, []);
  assert.equal(s.openIds.size, 0);
  assert.deepEqual(account.connectionIds, []);
  // too little time: it is reported as possibly open
  s.connectGate = gate();
  const e2 = await caught(account.connect('42', 'grant-1', { timeoutMs: 1500 }));
  assert.deepEqual(await account.disconnectAll({ timeoutMs: 300 }), [e2.connectionId]);
  assert.deepEqual(account.connectionIds, [e2.connectionId]);
  s.connectGate.open();
  // an id that never opened: done after a few seconds
  s.connectGate = undefined; s.connectFailure = { code: grpc.status.UNAVAILABLE, details: 'lost' };
  const own = new TradeLockerAccount({ apiKey: 'key-1', grpcServer: `http://127.0.0.1:${fake.port}` });
  await caught(own.connect('43', 'grant-1'));
  assert.deepEqual(await own.disconnectAll(), []);
  own.close();
});

test('disconnect takes no signal, so it works in a program that is being stopped', async () => {
  await signIn();
  await account.disconnect(undefined, { signal: AbortSignal.abort() });
  assert.equal(s.disconnected.length, 1);
});

// ---------------------------------------------------------------- printing

test('printing never shows the key, the sign-in state or a connection id', async () => {
  const own = await fixed();
  const service = new TradeLockerService(own), sugar = new TradeLockerSugar(own);
  await sugar.buyMarket('EURUSD', '1');
  const stream = own.onAccount();
  await stream.next();
  s.sendFailure = grpc.status.UNAVAILABLE;
  const lost = await caught(own.orderSend(tradeCalls.orderSend));
  lost.command = { connectionId: GUID }; lost.results = [{ connectionId: GUID }];
  s.connectFailure = { code: grpc.status.UNAVAILABLE, details: 'lost' };
  const connectError = await caught(own.connect('42'));
  const things = { own, service, sugar, stream, lost, connectError, holder: { bot: { own, stream, list: [service] } } };
  for (const [name, thing] of Object.entries(things)) {
    for (const text of [util.inspect(thing, { depth: 12 }), util.inspect(thing, { depth: 12, customInspect: false, breakLength: Infinity }), util.inspect(thing, { depth: 4, showHidden: true }), String(thing), JSON.stringify(thing) ?? '', thing.stack ?? '']) {
      for (const secret of ['secret-key-1', 'secret-state', GUID]) assert.ok(!text.includes(secret), `${name} shows ${secret}: ${text.slice(0, 300)}`);
    }
  }
  assert.equal(lost.connectionId, GUID);
  assert.equal(own.apiKey, 'secret-key-1');
  stream.stop(); own.close();
});

// ---------------------------------------------------------------- limits

test('times are checked', async () => {
  for (const bad of [0, -1, NaN, Infinity, 2147483648, '5', null]) {
    if (bad !== null) {
      for (const name of ['callTimeoutMs', 'streamSilenceMs']) assert.throws(() => new TradeLockerAccount({ apiKey: 'k', [name]: bad }), RangeError, `${name} ${bad}`);
      assert.throws(() => { account.callTimeoutMs = bad; }, RangeError);
      await assert.rejects(account.symbols({ timeoutMs: bad }), RangeError);
      await assert.rejects(account.orderSend(tradeCalls.orderSend, { timeoutMs: bad }), RangeError);
      await assert.rejects(account.disconnectAll({ timeoutMs: bad }), RangeError);
      const service = new TradeLockerService(account);
      await assert.rejects(service.waitForResult({ operation: 'OrderSend', clientRequestId: 'request-1' }, { timeoutMs: bad }), RangeError);
      await assert.rejects(service.resolveOutcome({ operation: 'OrderSend', clientRequestId: 'request-1' }, { noRecordMs: bad }), RangeError);
      await assert.rejects(new TradeLockerSugar(account).buyMarketAndWait('EURUSD', '1', { waitMs: bad }), RangeError);
    }
  }
  await assert.rejects(account.symbols({ connectionId: '' }), TypeError);
  assert.deepEqual(s.calls, {});
});

// ---------------------------------------------------------------- stopping a stream, slow loops

test('a stream can be stopped from anywhere while the loop waits', async () => {
  for (const how of ['stop', 'return']) {
    const stream = account.onAccount();
    let n = 0;
    for await (const _ of stream) if (++n === 1) setTimeout(() => { stream[how](); stream[how](); }, 20); // the loop waits for the second event
    assert.equal(n, 1);
    assert.deepEqual(await stream.next(), { done: true, value: undefined });
  }
  await until(() => s.streamsEnded === 2);
  const never = account.onAccount(); // stopped before it was started
  never.stop();
  assert.equal((await never.next()).done, true);
  for (let i = 0; i < 200; i++) { // at every moment
    const stream = account.onAccount();
    const loop = (async () => { for await (const _ of stream); })();
    setTimeout(() => stream.stop(), i % 20);
    await loop;
  }
});

test('a slow loop gets the newest list, not old ones', async () => {
  s.burst = 100;
  const seen = [];
  let all = false; // the service ended the stream, so the SDK has read everything
  for await (const e of account.onTrade({ onReconnect: () => { all = true; s.burst = 0; } })) {
    seen.push(Number(e.sequence));
    if (seen.length === 2) break;
    await until(() => all);
  }
  assert.deepEqual(seen, [1, 100]);
});

test('a slow loop gets the newest quote of every symbol', async () => {
  s.burst = 50;
  let all = false;
  const stream = account.onQuotes(['a', 'b', 'c'], { onReconnect: () => { all = true; s.burst = 0; s.silentStream = true; } });
  const first = await stream.next();
  await until(() => all);
  const rest = [await stream.next(), await stream.next(), await stream.next()].map((r) => [r.value.quote.symbolId, r.value.quote.bid]);
  stream.stop();
  assert.equal(first.value.quote.symbolId, 'a');
  assert.deepEqual(rest.sort(), [['a', '148'], ['b', '149'], ['c', '150']]);
});

test('an error in the background reaches the loop and nothing else', async () => {
  const stray = [];
  const note = (e) => stray.push(e);
  process.on('unhandledRejection', note);
  const stream = account.onTrade(); // the service refuses it
  stream.next().catch(() => {});
  await sleep(100);
  const unread = account.onTrade();
  void unread.next().catch(() => {});
  account.close();
  await sleep(50);
  process.removeListener('unhandledRejection', note);
  assert.deepEqual(stray, []);
});

// ---------------------------------------------------------------- third review

test('a refused question does not make a lost trade look refused', async () => {
  const service = new TradeLockerService(account);
  s.sendFailure = grpc.status.UNAVAILABLE;
  const e = await caught(account.orderSend(tradeCalls.orderSend));
  s.sendFailure = null;
  const c = await account.orderSend(tradeCalls.orderSend);
  for (const [code, details] of [['UNAUTHENTICATED', 'API_KEY_INVALID: x'], ['PERMISSION_DENIED', 'INSUFFICIENT_FUNDS: x'], ['NOT_FOUND', 'TERMINAL_INSTANCE_NOT_FOUND: x']]) {
    for (const ask of [() => service.resolveOutcome(e), () => service.resolveOutcome(c), () => service.waitForResult(c)]) {
      s.commandAnswers = [{ code: grpc.status[code], details }];
      const r = await caught(ask());
      assert.ok(r instanceof TradeOutcomeUnknownError && !r.isRefusal, details);
      assert.equal(r.cause.code, details.split(':')[0]);
      assert.ok([e.clientRequestId, c.clientRequestId].includes(r.clientRequestId));
    }
  }
  // errors made up by the network are asked again
  for (const f of [{ code: grpc.status.RESOURCE_EXHAUSTED, details: 'Bandwidth exhausted or memory limit exceeded' }, { code: grpc.status.PERMISSION_DENIED, details: 'Received HTTP status code 403' }, { code: grpc.status.UNIMPLEMENTED, details: 'Received HTTP status code 404' }]) {
    s.commandAnswers = [f, f];
    assert.equal((await service.resolveOutcome(e)).state, 'COMPLETED');
  }
});

test('nothing reaches another account while a Connect to it is running, late or lost', async () => {
  for (const how of ['late', 'lost']) {
    const own = await fixed();
    s.sent = [];
    const sugar = new TradeLockerSugar(own);
    await own.disconnect();
    s.connectGate = gate(); const calls = s.connectCalls;
    if (how === 'lost') s.connectFailure = { code: grpc.status.UNAVAILABLE, details: 'lost' };
    const early = own.orderSend.bind(own, tradeCalls.orderSend, own.pin());
    const connecting = own.connect('43').catch((x) => x);
    await until(() => s.connectCalls === calls + 1);
    const during = [caught(own.orderSend(tradeCalls.orderSend)), caught(sugar.close('p1', '5'))];
    s.accountOf[GUID] = '43'; // the service has opened it, only the answer is late
    await sleep(50);
    assert.deepEqual(s.sent, [], how);
    s.connectGate.open();
    for (const e of await Promise.all(during)) assert.equal(e.code, 'CONNECTION_CHANGED', how);
    await connecting;
    assert.equal((await caught(early())).code, 'CONNECTION_CHANGED', how);
    assert.deepEqual(s.sent, [], how);
    s.connectGate = undefined; s.connectFailure = null;
    own.close();
  }
});

test('a refused Connect to another account changes nothing on the open one', async () => {
  const own = await fixed();
  const stream = own.onAccount();
  await stream.next();
  s.connectGate = gate(); s.connectFailure = { code: grpc.status.ALREADY_EXISTS, details: 'CONNECTION_ID_IN_USE: x' };
  const refused = caught(own.connect('43'));
  await until(() => s.connectCalls === 2);
  const order = own.orderSend(tradeCalls.orderSend); // waits for the end of the Connect
  await sleep(50);
  assert.equal(s.sent.length, 0);
  s.connectGate.open();
  assert.equal((await refused).code, 'CONNECTION_ID_IN_USE');
  assert.equal((await order).state, 'SUBMITTED');
  assert.equal(s.streamsEnded, 0);
  // a stop does not wait for the Connect
  s.connectGate = gate();
  const again = caught(own.connect('43'));
  const stop = stopper();
  const waiting = caught(own.orderSend(tradeCalls.orderSend, { signal: stop.signal }));
  await sleep(20);
  stop.abort();
  const e = await waiting; // the service has not answered the Connect
  assert.ok(e.code === 'CANCELLED' && e.nothingSent);
  s.connectGate.open();
  await again;
  stream.stop(); own.close();
});

test('connectByToken and then connect to the same account goes on', async () => {
  s.tokenAccount = '42';
  const own = new TradeLockerAccount({ apiKey: 'key-1', grpcServer: `http://127.0.0.1:${fake.port}`, id: GUID });
  await own.connectByToken();
  const stream = own.onAccount();
  await stream.next();
  s.sendFailure = grpc.status.UNAVAILABLE;
  const e = await caught(own.orderSend(tradeCalls.orderSend));
  await own.connect('42', 'grant-1');
  assert.equal((await new TradeLockerService(own).resolveOutcome(e)).state, 'COMPLETED');
  await sleep(30);
  assert.equal(s.streamsEnded, 0);
  stream.stop(); own.close();
});

test('a fixed id counts as used as soon as anything is sent with it, and disconnectAll closes it', async () => {
  s.tokenAccount = '42';
  const uses = {
    connectByToken: (a) => a.connectByToken(), reconnect: (a) => a.reconnect(), read: (a) => a.accountSummary(), capabilities: (a) => a.getCapabilities(),
    trade: (a) => a.positionClose(tradeCalls.positionClose),
    lostTrade: async (a) => { s.sendFailure = grpc.status.UNAVAILABLE; await caught(a.orderSend(tradeCalls.orderSend)); s.sendFailure = null; },
    refusedRead: async (a) => { s.summaryFailures = [{ code: grpc.status.FAILED_PRECONDITION, details: 'REAUTHENTICATION_REQUIRED' }]; await caught(a.accountSummary()); },
    lostRead: async (a) => { s.failReads = 3; await caught(a.symbols()); s.failReads = 0; },
    question: (a) => a.getCommand('OrderSend', 'request-1'),
    wait: (a) => new TradeLockerService(a).waitForResult({ operation: 'OrderSend', clientRequestId: 'request-1' }),
    stream: async (a) => { for await (const _ of a.onAccount()) break; },
    refusedStream: (a) => caught(a.onTrade().next()),
    other: async (a) => { await a.accountSummary(); await a.connect('42', 'grant-1', { connectionId: '22222222-2222-3333-4444-555555555555' }); await a.disconnect(); },
  };
  for (const [name, use] of Object.entries(uses)) {
    const own = new TradeLockerAccount({ apiKey: 'key-1', grpcServer: `http://127.0.0.1:${fake.port}`, id: GUID });
    assert.deepEqual(own.connectionIds, [], name);
    await use(own);
    assert.deepEqual(own.connectionIds, [GUID], name);
    s.disconnected = [];
    assert.deepEqual(await own.disconnectAll(), [], name);
    assert.deepEqual(s.disconnected, [GUID], name);
    assert.deepEqual(await own.disconnectAll(), []);
    assert.equal(s.disconnected.length, 1, 'closed once');
    own.close();
  }
  // nothing was sent with it: it is not touched
  const unused = new TradeLockerAccount({ apiKey: 'key-1', grpcServer: `http://127.0.0.1:${fake.port}`, id: GUID });
  s.disconnected = [];
  await caught(unused.orderSend({ ...tradeCalls.orderSend, quantity: '0' }));
  s.connectFailure = { code: grpc.status.NOT_FOUND, details: 'GRANT_NOT_FOUND: x' };
  await caught(unused.connect('42', 'grant-1'));
  s.connectFailure = null;
  assert.deepEqual(await unused.disconnectAll(), []);
  assert.deepEqual(s.disconnected, []);
  // the service says that it does not exist: not used any more
  await unused.accountSummary();
  s.summaryFailures = [{ code: grpc.status.NOT_FOUND, details: 'TERMINAL_INSTANCE_NOT_FOUND: gone' }];
  await caught(unused.accountSummary());
  assert.deepEqual(unused.connectionIds, []);
  // a failed disconnect keeps it
  await unused.accountSummary();
  s.disconnectFailure = { code: grpc.status.UNAVAILABLE, details: 'down' };
  assert.deepEqual(await unused.disconnectAll(), [GUID]);
  assert.deepEqual(unused.connectionIds, [GUID]);
  s.disconnectFailure = null;
  unused.close();
});

test('connectByToken and reconnect remember a connection that is not the one of the constructor', async () => {
  s.tokenAccount = '42';
  for (const use of ['connectByToken', 'reconnect']) {
    const own = new TradeLockerAccount({ apiKey: 'key-1', grpcServer: `http://127.0.0.1:${fake.port}` });
    await (use === 'reconnect' ? own.reconnect(false, { connectionId: GUID }) : own.connectByToken({ connectionId: GUID }));
    assert.deepEqual(own.connectionIds, [GUID], use);
    own.close();
  }
});

test('a slow disconnect does not use up the time of the others', async () => {
  await signIn(); await account.connect('43');
  const [a, b] = account.connectionIds;
  s.disconnectHang = a;
  assert.deepEqual(await account.disconnectAll({ timeoutMs: 3000 }), [a]);
  assert.deepEqual(account.connectionIds, [a]);
  assert.ok(s.disconnected.includes(b));
  await account.connect('44'); await account.connect('45');
  s.disconnectHang = true; // all of them hang
  const started = Date.now();
  assert.equal((await account.disconnectAll({ timeoutMs: 5000 })).length, 3);
  assert.ok(Date.now() - started < 9500, 'they run at the same time: one after another takes 15 s');
});

test('a connection id or key that cannot be sent is refused at once', async () => {
  const service = new TradeLockerService(account);
  for (const bad of ['a\nb', 'a\r', ' ', 'é']) {
    await assert.rejects(account.disconnect(bad), TypeError);
    await assert.rejects(account.orderSend(tradeCalls.orderSend, { connectionId: bad }), TypeError);
    await assert.rejects(service.waitForResult({ operation: 'OrderSend', clientRequestId: 'request-1', connectionId: bad }), TypeError);
    if (bad.trim()) assert.throws(() => new TradeLockerAccount({ apiKey: 'x' + bad + 'y' }), TypeError);
  }
  await assert.rejects(account.history(null), TypeError);
  assert.deepEqual(s.calls, {});
});

// ---------------------------------------------------------------- last review

const SPELLINGS = { upper: GUID.replace(/1/g, 'A').toUpperCase(), noDashes: GUID.replace(/1/g, 'a').replace(/-/g, ''), upperNoDashes: GUID.replace(/1/g, 'a').replace(/-/g, '').toUpperCase() };
const NORMAL = GUID.replace(/1/g, 'a');

test('a connection id has one spelling', async () => {
  for (const [name, id] of Object.entries(SPELLINGS)) {
    const own = new TradeLockerAccount({ apiKey: 'key-1', grpcServer: `http://127.0.0.1:${fake.port}`, id });
    assert.equal(own.id, NORMAL, name);
    await own.connect('42', 'grant-1');
    assert.equal(s.idOnConnect, NORMAL);
    assert.deepEqual(own.connectionIds, [NORMAL]);
    await own.accountSummary({ connectionId: id });
    assert.equal(s.idOnSummary, NORMAL);
    s.sendFailure = grpc.status.UNAVAILABLE;
    const e = await caught(own.orderSend({ ...tradeCalls.orderSend, clientRequestId: 'spelled-01' }, { connectionId: id }));
    assert.equal(e.connectionId, NORMAL);
    await caught(own.orderSend({ ...tradeCalls.orderSend, clientRequestId: 'spelled-01' }, { connectionId: NORMAL }));
    s.sendFailure = null; s.commandIds = [];
    const service = new TradeLockerService(own);
    await service.resolveOutcome({ operation: 'OrderSend', clientRequestId: 'spelled-01' }); // one connection, not two
    await service.waitForResult({ operation: 'OrderSend', clientRequestId: 'spelled-01', connectionId: id });
    assert.deepEqual(s.commandIds, [NORMAL, NORMAL]);
    s.disconnected = [];
    await own.disconnect(id);
    assert.deepEqual(s.disconnected, [NORMAL]);
    assert.deepEqual(own.connectionIds, []);
    await own.connect('42', 'grant-1', { connectionId: id });
    assert.deepEqual(own.connectionIds, [NORMAL]);
    assert.deepEqual(await own.disconnectAll(), []);
    own.close();
  }
  // request ids are not touched: the service takes them as they are
  await account.orderSend({ ...tradeCalls.orderSend, clientRequestId: 'AbCdEf-01' });
  assert.equal(s.last.getClientRequestId(), 'AbCdEf-01');
});

test('no spelling of an id lets an order reach the other account', async () => {
  for (const [name, id] of Object.entries(SPELLINGS)) {
    for (const how of ['late', 'lost']) {
      s.connectGate = undefined; s.connectFailure = null; s.sent = [];
      const own = new TradeLockerAccount({ apiKey: 'key-1', grpcServer: `http://127.0.0.1:${fake.port}`, id });
      await own.connect('42', 'grant-1');
      const sugar = new TradeLockerSugar(own);
      await own.disconnect();
      const early = own.orderSend.bind(own, tradeCalls.orderSend, own.pin({ connectionId: id }));
      s.connectGate = gate(); const calls = s.connectCalls;
      if (how === 'lost') s.connectFailure = { code: grpc.status.UNAVAILABLE, details: 'lost' };
      const connecting = own.connect('43').catch((x) => x);
      await until(() => s.connectCalls === calls + 1);
      const during = [caught(own.orderSend(tradeCalls.orderSend, { connectionId: id })), caught(sugar.close('p1', '5'))];
      s.accountOf[NORMAL] = '43';
      await sleep(20);
      assert.deepEqual(s.sent, [], `${name} ${how}`);
      s.connectGate.open();
      for (const e of await Promise.all(during)) assert.equal(e.code, 'CONNECTION_CHANGED', `${name} ${how}`);
      await connecting;
      assert.equal((await caught(early())).code, 'CONNECTION_CHANGED', `${name} ${how}`);
      assert.deepEqual(s.sent, [], `${name} ${how}`);
      own.close();
    }
  }
});

test('log libraries do not see the grant or the connection id', async () => {
  const own = new TradeLockerAccount({ apiKey: 'key-1', grpcServer: `http://127.0.0.1:${fake.port}`, id: GUID });
  const reply = await own.authenticate({ email: 'a' });
  const connected = await own.connect('42');
  const token = (s.tokenAccount = '42', await own.connectByToken());
  const again = await own.reconnect();
  const command = await own.orderSend({ ...tradeCalls.orderSend, symbolId: '7"quoted"' });
  const asked = await own.getCommand('OrderSend', 'request-1');
  const waited = await new TradeLockerService(own).waitForResult({ operation: 'OrderSend', clientRequestId: 'request-1', orderType: 'limit' });
  const closed = await new TradeLockerSugar(own).closeAll();
  for (const thing of [reply, connected, token, again, command, asked, waited, closed, { deep: [command] }, { ...command }, Object.assign({}, connected)]) {
    for (const text of [util.inspect(thing, { depth: 9 }), JSON.stringify(thing), JSON.stringify(Object.entries(thing))]) {
      assert.ok(!text.includes(GUID) && !text.includes('grant-1'), text);
    }
  }
  // the values are there for those who ask
  assert.deepEqual([reply.grantId, connected.id, token.id, command.connectionId, asked.connectionId, waited.connectionId, closed[0].connectionId], ['grant-1', GUID, GUID, GUID, GUID, GUID, GUID]);
  const plain = JSON.parse(JSON.stringify(commandToPlain(command)));
  assert.equal(plain.connectionId, GUID);
  s.commandIds = [];
  await new TradeLockerService(account).waitForResult(plain); // another account object
  assert.deepEqual(s.commandIds, [GUID]);
  own.close();
});
