// Live prices for 30 seconds: node examples/streaming.js
const { TradeLockerService } = require('../src/index.js');
const { run } = require('./connection.js');

run(async (account, signal) => {
  const symbol = await new TradeLockerService(account).symbol(process.env.SYMBOL || 'EURUSD', { signal });
  const onReconnect = (r) => console.log(`${r.stream} lost (${r.cause.code}), subscribing again in ${r.waitMs} ms`);
  const stream = account.onQuotes([symbol.id], { signal, onReconnect }); // Ctrl+C ends it
  const timer = setTimeout(stream.stop, Number(process.env.SECONDS || 30) * 1000);
  try {
    for await (const event of stream) {
      if (event.quote) console.log(`${event.quote.bid} / ${event.quote.ask}`);
    }
  } finally { clearTimeout(timer); }
  signal.throwIfAborted();
});
