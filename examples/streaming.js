// Live prices for 30 seconds: node examples/streaming.js
const { TradeLockerService } = require('../src/index.js');
const { run } = require('./connection.js');

run(async (account, interrupted) => {
  const symbol = await new TradeLockerService(account).symbol(process.env.SYMBOL || 'EURUSD');
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), Number(process.env.SECONDS || 30) * 1000);
  interrupted.addEventListener('abort', () => stop.abort(), { once: true });
  const onReconnect = (r) => console.log(`${r.stream} lost (${r.cause.code}), subscribing again in ${r.waitMs} ms`);
  for await (const event of account.onQuotes([symbol.id], { signal: stop.signal, onReconnect })) {
    if (event.quote) console.log(`${event.quote.bid} / ${event.quote.ask}`);
  }
  clearTimeout(timer);
});
