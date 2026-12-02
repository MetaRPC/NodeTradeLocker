// What really goes over the wire. grpc-js can send a call again by itself (a retry or hedging policy from a service config, or its "transparent"
// retry after HTTP/2 REFUSED_STREAM). None of that may ever replay a trading call.
const { test } = require('node:test');
const assert = require('node:assert');
const http2 = require('node:http2');
const net = require('node:net');
const grpc = require('@grpc/grpc-js');
const { TradeLockerAccount, TradeOutcomeUnknownError } = require('../src/index.js');
const { startFake, tradeCalls } = require('./fake.js');

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A bare HTTP/2 server that reads each whole request, counts it and then does `answer`.
async function rawServer(answer) {
  const requests = [];
  const sessions = new Set();
  const server = http2.createServer();
  server.on('session', (session) => { sessions.add(session); session.on('error', () => {}); });
  server.on('stream', (stream, headers) => {
    let bytes = 0;
    stream.on('error', () => {});
    stream.on('data', (d) => { bytes += d.length; });
    stream.on('end', () => { requests.push({ path: headers[':path'], bytes }); answer(stream, server); });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { requests, url: `http://127.0.0.1:${server.address().port}`, stop() { for (const x of sessions) x.destroy(); server.close(); } };
}

test('the channel never retries by itself and comes back soon after an outage', () => {
  const options = (channelOptions) => {
    const account = new TradeLockerAccount({ apiKey: 'key-1', channelOptions });
    const seen = account.grpcChannel.internalChannel.getOptions();
    account.close();
    return seen;
  };
  assert.equal(options()['grpc.max_reconnect_backoff_ms'], 5000);
  assert.equal(options()['grpc.keepalive_time_ms'], 20000);
  assert.equal(options()['grpc.keepalive_timeout_ms'], 10000);
  const own = options({ 'grpc.enable_retries': 1, 'grpc.service_config_disable_resolution': 0, 'grpc.max_reconnect_backoff_ms': 9000 });
  assert.equal(own['grpc.enable_retries'], 0);
  assert.equal(own['grpc.service_config_disable_resolution'], 1);
  assert.equal(own['grpc.max_reconnect_backoff_ms'], 9000);
});

for (const [name, code] of [['NO_ERROR', 0], ['INTERNAL_ERROR', 2], ['CANCEL', 8]]) {
  test(`a stream cut without a status (${name}) is subscribed again, and a read is tried again`, async () => {
    const raw = await rawServer((stream) => { stream.respond({ ':status': 200, 'content-type': 'application/grpc' }, { waitForTrailers: true }); stream.write(Buffer.alloc(5)); setTimeout(() => stream.close(code), 400); });
    const account = new TradeLockerAccount({ apiKey: 'key-1', grpcServer: raw.url });
    try {
      const causes = [];
      let n = 0;
      for await (const _ of account.onTrade({ onReconnect: (r) => causes.push(r.cause.statusCode) })) if (++n === 2) break;
      assert.deepEqual(causes, [grpc.status.UNAVAILABLE]);
      const before = raw.requests.length;
      await assert.rejects(account.symbols(), (e) => e.statusCode === grpc.status.UNAVAILABLE);
      assert.equal(raw.requests.length - before, 3);
    } finally { account.close(); raw.stop(); }
  });
}

test('a trade cut without a status is an unknown outcome, sent once', async () => {
  for (const code of [0, 2, 8]) {
    const raw = await rawServer((stream) => { stream.respond({ ':status': 200, 'content-type': 'application/grpc' }, { waitForTrailers: true }); stream.write(Buffer.alloc(5)); setTimeout(() => stream.close(code), 400); });
    const account = new TradeLockerAccount({ apiKey: 'key-1', grpcServer: raw.url });
    try {
      for (const [method, request] of Object.entries(tradeCalls)) await assert.rejects(account[method](request), TradeOutcomeUnknownError);
      await pause(100);
      assert.equal(raw.requests.length, 5);
    } finally { account.close(); raw.stop(); }
  }
});

test('the API key and the password do not follow a redirect', async () => {
  const other = [];
  const target = http2.createServer();
  target.on('stream', (stream, headers) => { other.push(headers); stream.close(); });
  await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve));
  const raw = await rawServer((stream) => { stream.respond({ ':status': 307, location: `http://127.0.0.1:${target.address().port}/x` }); stream.end(); });
  const account = new TradeLockerAccount({ apiKey: 'key-1', grpcServer: raw.url });
  try {
    await assert.rejects(account.authenticate({ email: 'a', password: 'b' }));
    await assert.rejects(account.accountSummary());
    assert.equal(raw.requests.length, 2);
    assert.deepEqual(other, []);
  } finally { account.close(); raw.stop(); target.close(); }
});

test('a dead link is noticed by the ping', async () => {
  // a proxy that stops moving bytes on the links it has, and works for new links
  const fake = await startFake();
  const pairs = [];
  const proxy = net.createServer((client) => {
    const pair = { client, server: net.connect(fake.port, '127.0.0.1'), dead: false };
    pairs.push(pair);
    for (const [from, to] of [[pair.client, pair.server], [pair.server, pair.client]]) {
      from.on('data', (d) => { if (!pair.dead) to.write(d); });
      from.on('error', () => {});
      from.on('close', () => to.destroy());
    }
  });
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const account = new TradeLockerAccount({ apiKey: 'key-1', grpcServer: `http://127.0.0.1:${proxy.address().port}`, callTimeoutMs: 25000,
    channelOptions: { 'grpc.keepalive_time_ms': 1000, 'grpc.keepalive_timeout_ms': 3000 } });
  try {
    await account.accountSummary();
    for (const p of pairs) p.dead = true;
    const started = Date.now();
    await account.accountSummary();
    assert.ok(Date.now() - started < 20000, `recovered after ${Date.now() - started} ms`);
    assert.ok(pairs.length >= 2, 'a new link');
  } finally { account.close(); proxy.close(); for (const p of pairs) { p.client.destroy(); p.server.destroy(); } fake.stop(); }
});

const REPLAY_POLICIES = {
  retry: { retryPolicy: { maxAttempts: 5, initialBackoff: '0.01s', maxBackoff: '0.02s', backoffMultiplier: 1, retryableStatusCodes: ['UNAVAILABLE'] } },
  hedging: { hedgingPolicy: { maxAttempts: 5, hedgingDelay: '0.01s', nonFatalStatusCodes: ['UNAVAILABLE'] } },
};
for (const [kind, policy] of Object.entries(REPLAY_POLICIES)) {
  test(`a ${kind} policy in a service config cannot replay a trade`, async () => {
    const config = JSON.stringify({ loadBalancingConfig: [], methodConfig: [{ name: [{}], ...policy }] });
    const fake = await startFake({ channelOptions: { 'grpc.service_config': config, 'grpc.enable_retries': 1 } });
    try {
      fake.s.sendFailure = grpc.status.UNAVAILABLE;
      for (const [method, request] of Object.entries(tradeCalls)) {
        await assert.rejects(fake.account[method](request), TradeOutcomeUnknownError);
        await pause(100);
        assert.equal(fake.s.calls[method], 1, method);
      }
    } finally { fake.stop(); }
  });
}

const page = (status) => (stream) => { stream.respond({ ':status': status, 'content-type': 'text/html' }); stream.end('page'); };
const redirect = (status) => (stream, server) => { stream.respond({ ':status': status, location: `http://localhost:${server.address().port}/other` }); stream.end(); };
const LOST = {
  'a refused stream': (stream) => stream.close(http2.constants.NGHTTP2_REFUSED_STREAM),
  'a dropped connection': (stream) => stream.session.destroy(),
  'a GOAWAY': (stream) => { stream.session.goaway(http2.constants.NGHTTP2_NO_ERROR, 0); stream.session.destroy(); },
  'a reset stream': (stream) => stream.close(http2.constants.NGHTTP2_CANCEL),
  'a gateway error page': (stream) => { stream.respond({ ':status': 502, 'content-type': 'text/html' }); stream.end('bad gateway'); },
  'a gateway timeout': (stream) => { stream.respond({ ':status': 504, 'content-type': 'text/html' }); stream.end('timeout'); },
  'a redirect 301': redirect(301), 'a redirect 302': redirect(302), 'a redirect 303': redirect(303), 'a redirect 307': redirect(307), 'a redirect 308': redirect(308),
  'a page 401': page(401), 'a page 403': page(403), 'a page 404': page(404), 'a page 429': page(429),
  'a page without gRPC': (stream) => { stream.respond({ ':status': 200, 'content-type': 'text/html' }); stream.end('<html>hello</html>'); },
  'missing trailers': (stream) => { stream.respond({ ':status': 200, 'content-type': 'application/grpc' }); stream.end(); },
  ...Object.fromEntries(Array.from({ length: 14 }, (_, code) => [`a stream reset with code ${code}`, (stream) => stream.close(code)])),
  ...Object.fromEntries([1, 2, 11, 12].map((code) => [`a GOAWAY with code ${code}`, (stream) => { stream.session.goaway(code, 0); stream.session.destroy(); }])),
  'an OK without a reply': (stream) => {
    stream.on('wantTrailers', () => stream.sendTrailers({ 'grpc-status': '0' }));
    stream.respond({ ':status': 200, 'content-type': 'application/grpc' }, { waitForTrailers: true });
    stream.end();
  },
};
for (const [what, answer] of Object.entries(LOST)) {
  test(`a trade is on the wire exactly once after ${what}`, async () => {
    const raw = await rawServer(answer);
    const account = new TradeLockerAccount({ apiKey: 'key-1', grpcServer: raw.url, callTimeoutMs: 20000 });
    try {
      const before = raw.requests.length;
      for (const [method, request] of Object.entries(tradeCalls)) {
        const name = method[0].toUpperCase() + method.slice(1);
        await assert.rejects(account[method](request), (e) => e instanceof TradeOutcomeUnknownError && e.operation === name && e.clientRequestId.length === 32);
        await pause(60);
        const mine = raw.requests.filter((r) => r.path.endsWith('/' + name));
        assert.equal(mine.length, 1, `${name} reached the server ${mine.length} times`);
        assert.ok(mine[0].bytes > 5, 'the whole request was received');
      }
      assert.equal(raw.requests.length, before + 5);
    } finally { account.close(); raw.stop(); }
  });
}

test('a Connect that the network cut off is never taken for a refusal', async () => {
  for (const [what, answer] of Object.entries(LOST)) {
    const raw = await rawServer(answer);
    const account = new TradeLockerAccount({ apiKey: 'key-1', grpcServer: raw.url, callTimeoutMs: 20000 });
    try {
      let e;
      try { await account.connect('42', 'grant-1'); } catch (x) { e = x; }
      assert.ok(e, what);
      assert.deepEqual(account.connectionIds, [e.connectionId], `${what}: ${e.code}`);
      assert.equal(raw.requests.length, 1, what);
    } finally { account.close(); raw.stop(); }
  }
});
