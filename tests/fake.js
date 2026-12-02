// An in-process gRPC server that plays the MetaRPC TradeLocker service. No network.
const { randomUUID } = require('node:crypto');
const grpc = require('@grpc/grpc-js');
const { pb, grpcPb, TradeLockerAccount } = require('../src/index.js');

const TRADES = ['orderSend', 'orderCancel', 'orderModify', 'positionClose', 'positionModify'];
const decimal = (text) => { const d = new pb.DecimalValue(); d.setValue(text); return d; };
const fail = (code, details) => ({ code, details });
const header = (call, name) => call.metadata.get(name)[0];

async function startFake(options = {}) {
  const s = {
    calls: {}, accountOf: {}, sent: [], disconnected: [], commandAnswers: [], symbolsCalls: 0, connectCalls: 0, streamCalls: 0, getCommandCalls: 0, failReads: 0, failStreams: 0, streamsEnded: 0,
    sendFailure: null, sendDetail: '', hangTrades: false, commandState: 'COMPLETED', missingCommand: false,
  };
  const trade = (name) => (call, cb) => {
    s.calls[name] = (s.calls[name] ?? 0) + 1;
    s.last = call.request;
    s.lastId = header(call, 'id');
    s.sent.push({ name, id: s.lastId, request: call.request });
    s.onTradeCall?.(name);
    if (s.hangTrades) return;
    if (s.sendFailure !== null && !(s.failOnlyNth && s.sent.length !== s.failOnlyNth)) return cb(fail(s.sendFailure, s.sendDetail));
    if (s.emptyCommand) return cb(null, new pb.Command());
    const c = new pb.Command();
    c.setClientRequestId(call.request.getClientRequestId());
    c.setOperation(name[0].toUpperCase() + name.slice(1));
    const state = s.tradeStates?.shift() ?? s.tradeState ?? (s.rejectTrades ? 'REJECTED' : 'SUBMITTED');
    if (typeof state === 'object') return cb(state);
    c.setState(typeof state === 'number' ? state : pb.CommandState[state]);
    if (s.rejectTrades) c.setErrorCode('NOT_ENOUGH_MONEY');
    c.setUpdatedMs('9007199254740993');
    cb(null, c);
  };
  const server = new grpc.Server();
  server.addService(grpcPb.AuthenticationService, {
    authenticate(call, cb) {
      s.auth = call.request; s.keyOnAuth = header(call, 'apikey'); s.idOnAuth = header(call, 'id');
      const account = new pb.ProviderAccount();
      account.setAccountId('42'); account.setAccountNumber('1001'); account.setCurrency('USD');
      const reply = new pb.AuthenticationReply();
      reply.setGrantId('grant-1'); reply.addAccounts(account);
      cb(null, reply);
    },
  });
  server.addService(grpcPb.ConnectionService, {
    connect(call, cb) {
      s.connectCalls++; s.idOnConnect = header(call, 'id'); let answered = false; call.on('cancelled', () => { if (!answered) s.connectCancelled = true; });
      if (s.connectGate) { const f = s.connectFailure; s.connectGate.wait.then(() => finish(f)); return; }
      return finish(s.connectFailure);
      function finish(failure) {
      answered = true;
      if (failure) return cb(failure);
      if (call.request.getGrantId() !== 'grant-1') return cb(fail(grpc.status.NOT_FOUND, 'GRANT_NOT_FOUND: sign in again'));
      const data = new pb.ConnectionData();
      const id = s.forceId ?? s.idOnConnect ?? randomUUID();
      s.accountOf[id] = call.request.getAccountId();
      s.openIds?.add(id);
      data.setId(id); data.setAccountId(call.request.getAccountId()); data.setEnvironment('demo');
      data.setCreatedMs(s.createdMs ?? '9007199254740993');
      const reply = new pb.ConnectionReply(); reply.setData(data);
      cb(null, reply);
      }
    },
    connectByToken(call, cb) {
      const reply = new pb.ConnectionReply();
      if (s.tokenAccount) { const d = new pb.ConnectionData(); d.setId(header(call, 'id')); d.setAccountId(s.tokenAccount); d.setCreatedMs('9007199254740993'); reply.setData(d); }
      cb(null, reply);
    },
    reconnect(call, cb) { s.force = call.request.hasForceReconnection(); const r = new pb.ReconnectReply(); r.setData(new pb.ReconnectData()); cb(null, r); },
    disconnect(call, cb) { if (s.disconnectHang === true || (s.disconnectHang && s.disconnectHang === header(call, 'id'))) return; s.disconnected.push(header(call, 'id')); if (s.openIds && !s.openIds.delete(header(call, 'id'))) return cb(fail(grpc.status.NOT_FOUND, 'TERMINAL_INSTANCE_NOT_FOUND: gone')); const bad = s.disconnectFailures?.[header(call, 'id')] ?? s.disconnectFailure; if (bad) return cb(bad); cb(null, new pb.Empty()); },
  });
  server.addService(grpcPb.AccountHelperService, {
    accountSummary(call, cb) {
      s.idOnSummary = header(call, 'id'); s.keyOnSummary = header(call, 'apikey');
      s.summaryIds = [...(s.summaryIds ?? []), s.idOnSummary];
      if (s.summaryFailures?.length) { const f = s.summaryFailures.shift(); s.onSummaryFailure?.(); return cb(f); }
      const reply = new pb.AccountSummaryReply(); reply.setBalance(decimal('10000.12345678'));
      cb(null, reply);
    },
    openedOrders(call, cb) {
      const reply = new pb.Snapshot();
      s.openedCalls = (s.openedCalls ?? 0) + 1;
      const answer = s.positions ? s.positions(s.openedCalls) : [['p1', '7'], ['p2', '8']];
      if (!Array.isArray(answer)) return cb(answer);
      s.onOpened?.(s.openedCalls);
      if (s.hangOpenedFrom && s.openedCalls >= s.hangOpenedFrom) return;
      for (const [id, symbol, side = 'buy', quantity = '600.50'] of answer) {
        const p = new pb.Position(); p.setId(id); p.setSymbolId(symbol); p.setSide(side); p.setQuantity(decimal(quantity)); reply.addPositions(p); // [id, symbol, side, quantity]
      }
      cb(null, reply);
    },
    history(call, cb) { s.history = call.request; cb(null, new pb.HistoryReply()); },
    journal(call, cb) { cb(null, new pb.JournalReply()); },
  });
  server.addService(grpcPb.MarketInfoService, {
    symbols(call, cb) {
      s.symbolsCalls++;
      if (s.failReads-- > 0) return cb(fail(s.readFailure ?? grpc.status.UNAVAILABLE, 'SERVICE_STARTING: wait'));
      // account 43 has other symbol ids: 7 is gold there
      const list = s.symbolLists?.length ? s.symbolLists.shift() : s.symbols ?? (s.accountOf[header(call, 'id')] === '43' ? [['41', 'EURUSD'], ['7', 'XAUUSD']] : [['7', 'EURUSD']]);
      const reply = new pb.InstrumentsReply();
      for (const [id, name] of list) { const i = new pb.Instrument(); i.setId(id); i.setName(name); reply.addInstruments(i); }
      Promise.resolve(s.symbolsGate?.wait).then(() => cb(null, reply));
    },
    symbolInfo(call, cb) { cb(null, new pb.Instrument()); },
    quote(call, cb) { const q = new pb.Quote(); q.setSymbolId(call.request.getSymbolId()); q.setBid(decimal('1.10')); cb(null, q); },
    requiredMargin(call, cb) { cb(null, new pb.RequiredMarginReply()); },
  });
  const trading = Object.fromEntries(TRADES.map((name) => [name, trade(name)]));
  trading.getCommand = (call, cb) => {
    s.getCommandCalls++;
    s.commandIds = [...(s.commandIds ?? []), header(call, 'id')];
    const next = s.commandAnswers.shift();
    s.onGetCommand?.();
    if (next && typeof next === 'object') return cb(next);
    if (s.hangCommands) return;
    if (s.missingCommand) return cb(fail(grpc.status.NOT_FOUND, 'Command not found.'));
    const c = new pb.Command();
    c.setClientRequestId(call.request.getClientRequestId()); c.setOperation(call.request.getOperation());
    const state = next ?? s.commandState;
    c.setState(typeof state === 'number' ? state : pb.CommandState[state]);
    if (s.commandOrderId) c.setOrderId(s.commandOrderId);
    if (s.commandPositionId) c.setPositionId(s.commandPositionId);
    if (s.commandConfirmed) { const p = new pb.Position(); p.setId(s.commandConfirmed); c.setConfirmedPosition(p); }
    cb(null, c);
  };
  server.addService(grpcPb.TradingHelperService, trading);
  server.addService(grpcPb.QuoteHistoryService, { bars(call, cb) { s.bars = call.request; cb(null, new pb.BarsReply()); } });
  server.addService(grpcPb.SubscriptionServiceService, {
    onQuotes(call) {
      s.streamCalls++;
      s.streamIds = [...(s.streamIds ?? []), header(call, 'id')];
      if (s.silentStream) return;
      if (s.burst) {
        let n = 0;
        for (let i = 0; i < s.burst; i++) {
          for (const id of call.request.getSymbolIdsList()) {
            const q = new pb.Quote(); q.setSymbolId(id); q.setBid(decimal(String(++n)));
            const e = new pb.StreamEvent(); e.setSequence(String(n)); e.setKind('quote'); e.setQuote(q);
            call.write(e);
          }
        }
        call.end();
        return;
      }
      const q = new pb.Quote(); q.setSymbolId(call.request.getSymbolIdsList()[0]);
      const e = new pb.StreamEvent(); e.setSequence('9007199254740993'); e.setKind('quote'); e.setQuote(q);
      call.write(e);
      const f = s.streamFailures?.shift();
      if (f) call.emit('error', f);
      else if (s.failStreams-- > 0) call.emit('error', fail(grpc.status.UNAVAILABLE, 'SERVICE_STARTING: wait'));
      else call.end();
    },
    onTrade(call) {
      if (s.burst) {
        let n = 0;
        const timer = setInterval(() => {
          if (++n > s.burst) { clearInterval(timer); call.end(); return; } // the end tells the client that it has everything
          const p = new pb.Position(); p.setId('p' + n);
          const snap = new pb.Snapshot(); snap.addPositions(p);
          const e = new pb.StreamEvent(); e.setSequence(String(n)); e.setKind('snapshot'); e.setSnapshot(snap);
          call.write(e);
        }, 2);
        call.on('cancelled', () => clearInterval(timer));
        return;
      }
      call.emit('error', fail(grpc.status.PERMISSION_DENIED, 'INSUFFICIENT_FUNDS: top up'));
    },
    onAccount(call) {
      call.on('cancelled', () => { s.streamsEnded++; s.onStreamEnded?.(); });
      call.write(new pb.StreamEvent());
    },
  });
  server.addService(grpcPb.CapabilitiesService, { getCapabilities(call, cb) { const r = new pb.CapabilitiesReply(); r.setProvider('tradelocker'); cb(null, r); } });
  const port = await new Promise((resolve, reject) => server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (e, p) => (e ? reject(e) : resolve(p))));
  const account = new TradeLockerAccount({ apiKey: 'key-1', grpcServer: `http://127.0.0.1:${port}`, ...options });
  return { s, port, account, server, stop() { account.close(); server.forceShutdown(); } };
}

// The five trading calls with a valid request each.
const tradeCalls = {
  orderSend: { symbolId: '7', side: 'buy', type: 'market', quantity: '1000' },
  orderCancel: { orderId: 'o1' },
  orderModify: { orderId: 'o1', price: '1.1' },
  positionClose: { positionId: 'p1', quantity: '1000' },
  positionModify: { positionId: 'p1', stopLoss: { value: '1.05' } },
};

module.exports = { startFake, tradeCalls, TRADES };
