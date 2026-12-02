// Opens a small market position on a DEMO account, protects it and closes it: node examples/trading.js
//
// Ctrl+C before the buy: nothing is bought. After the buy: the program tries once to close the position. In every case it disconnects.
const { TradeLockerService, TradeLockerSugar, TradeOutcomeUnknownError } = require('../src/index.js');
const { run } = require('./connection.js');

run(async (account, signal) => {
  const service = new TradeLockerService(account);
  const sugar = new TradeLockerSugar(service);
  const symbol = await service.symbol(process.env.SYMBOL || 'EURUSD', { signal });
  const units = symbol.minQuantity ?? '1000';

  // On a netting account a new order changes the position you already have. This example must not touch it.
  if ((await service.positions(symbol.name, { signal })).length > 0) throw new Error(`You already have a position in ${symbol.name}. Nothing was bought.`);
  signal.throwIfAborted();

  // From here until the position is confirmed closed, every way out prints this warning.
  let warning = 'WARNING: a position may be open. Check your account. Do not just buy again.';
  try {
    // 1. Buy, wait for the result, find the position.
    let command, position, filled;
    try {
      ({ command, position, filled } = await sugar.buyMarketAndWait(symbol.name, units, { signal }));
    } catch (e) {
      if (!(e instanceof TradeOutcomeUnknownError)) { warning = undefined; throw e; } // refused, or stopped before anything was sent
      console.error(`buy ${e.clientRequestId}: ${e.message}`);
      command = await service.resolveOutcome(e); // the order was sent: find out what became of it, also after Ctrl+C
      if (command) command = await service.waitForResult(command);
      // There was no position in this symbol before, so a single one is ours.
      const mine = command ? (await service.positions(symbol.name)).filter((p) => p.side === 'buy') : [];
      if (mine.length === 1) [position, filled] = [mine[0], mine[0].quantity];
    }
    if (command) console.log(`buy ${command.clientRequestId}: ${command.state} ${command.errorCode}`);
    if (command?.state === 'REJECTED' || command?.state === 'EXPIRED_BEFORE_DISPATCH') { warning = undefined; return; }
    if (!position) { console.error('no position was found'); return; }
    warning = `WARNING: position ${position.id} may still be open. Check your account.`;
    console.log(`position ${position.id}: asked for ${units}, got ${filled ?? 'an unknown size'}`);
    if (!filled) { console.error('It is not clear which units belong to this order, so nothing is closed.'); return; }

    // 2. Protect it: a stop loss 5 % below the price. If that fails, the position is closed all the same.
    if (!signal.aborted) {
      try {
        const { bid } = await service.quote(symbol.name);
        const stopLoss = (Number(bid ?? position.price) * 0.95).toFixed(symbol.digits || 5);
        const answer = await service.waitForResult(await sugar.protect(position.id, { stopLoss }), { timeoutMs: 15_000, signal });
        console.log(`stop loss ${stopLoss}: ${answer.state} ${answer.errorCode}`);
      } catch (e) { console.error('The stop loss was not set:', e.code ?? e.name, e.message); }
    }
    if (signal.aborted) console.log('Closing the position first...');

    // 3. Close exactly the units of this order, once. An unknown outcome is looked up, never sent again.
    try {
      const closed = await service.waitForResult(await sugar.close(position.id, filled));
      console.log(`close: ${closed.state} ${closed.errorCode}`);
    } catch (e) {
      console.error('close:', e.code ?? e.name, e.message);
      if (e instanceof TradeOutcomeUnknownError) console.log('close:', (await service.resolveOutcome(e))?.state ?? 'no record');
    }

    // 4. Only the list of positions tells whether it is really gone.
    const left = (await service.positions()).find((p) => p.id === position.id);
    if (left) console.error(`position ${left.id} still has ${left.quantity} units`);
    else { warning = undefined; console.log('the position is closed'); }
  } finally {
    if (warning) { console.error(warning); process.exitCode = 1; }
  }
  signal.throwIfAborted();
});
