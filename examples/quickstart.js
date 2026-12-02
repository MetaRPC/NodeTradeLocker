// Balance and a quote: node examples/quickstart.js
const { TradeLockerService } = require('../src/index.js');
const { run } = require('./connection.js');

run(async (account, signal) => {
  const summary = await account.accountSummary({ signal });
  console.log(`balance ${summary.balance ?? 'not available'} ${summary.currency}, equity ${summary.equity ?? 'not available'}`);
  const { bid, ask } = await new TradeLockerService(account).quote(process.env.SYMBOL || 'EURUSD', { signal });
  console.log(`bid ${bid ?? 'not available'}, ask ${ask ?? 'not available'}`);
});
