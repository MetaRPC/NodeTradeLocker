// Opens a small market position on a DEMO account, protects it and closes it: node examples/trading.js
//
// Ctrl+C before the buy: nothing is bought. After the buy: the program tries once to close the position. In every case it disconnects.
// It acts only on the position that the answer to its own order names. Otherwise it prints a warning and closes nothing.
const { TradeLockerService, TradeLockerSugar, TradeOutcomeUnknownError } = require('../src/index.js');
const { run } = require('./connection.js');

run(async (account, signal, session) => {
  const service = new TradeLockerService(account);
  const sugar = new TradeLockerSugar(service);
  const symbol = await service.symbol(process.env.SYMBOL || 'EURUSD', { signal });
  const units = symbol.minQuantity ?? '1000';

  // On a netting account a new order changes the position you already have. This example must not touch it.
  if ((await service.positions(symbol.name, { signal })).length > 0) throw new Error(`You already have a position in ${symbol.name}. Nothing was bought.`);
  signal.throwIfAborted();

  // From here until the position is confirmed closed, every way out prints this warning.
  session.warning = 'WARNING: a position may be open. Check your account. Do not just buy again.';
  try {
    // 1. Buy, wait for the result, find the position.
    let command, position, kind, filled;
    try {
      const result = await sugar.buyMarketAndWait(symbol.name, units, { signal });
      ({ command, position, kind, filled } = result);
      if (result.note) console.log(result.note);
    } catch (e) {
      if (!(e instanceof TradeOutcomeUnknownError)) { session.warning = undefined; throw e; } // refused, or stopped before anything was sent
      console.error(`buy ${e.clientRequestId}: ${e.message}`);
      command = await service.resolveOutcome(e); // the order was sent: find out what became of it, also after Ctrl+C
      if (command) command = await service.waitForResult(command);
      // Only the position id of the command makes a position ours. Another trade can have the same size.
      const id = command && (command.positionId || command.confirmedPosition?.id);
      position = id ? (await service.positions(symbol.name)).find((p) => p.id === id) : undefined;
      kind = 'new'; // there was no position in this symbol before
      if (position?.side === 'buy' && Number(position.quantity) <= Number(units)) filled = position.quantity; // more than ordered: not only ours
    }
    if (command) console.log(`buy ${command.clientRequestId}: ${command.state} ${command.errorCode}`);
    if (command?.state === 'REJECTED' || command?.state === 'EXPIRED_BEFORE_DISPATCH') { session.warning = undefined; return; }
    if (!position) { console.error('no position was found that belongs to this order'); return; }
    session.warning = `WARNING: position ${position.id} may still be open. Check your account.`;
    console.log(`position ${position.id}: asked for ${units}, got ${filled ?? 'an unknown size'}`);
    if (!filled || kind !== 'new') { console.error('It is not clear which units belong to this order, so nothing is closed.'); return; }

    // The close is sent once, whoever asks for it first: the program or a closed window.
    let closing;
    const closeOnce = () => (closing ??= sugar.close(position.id, filled));
    session.close = closeOnce;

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
      const closed = await service.waitForResult(await closeOnce());
      console.log(`close: ${closed.state} ${closed.errorCode}`);
    } catch (e) {
      console.error('close:', e.code ?? e.name, e.message);
      if (e instanceof TradeOutcomeUnknownError) console.log('close:', (await service.resolveOutcome(e))?.state ?? 'no record');
    }

    // 4. Only the list of positions tells whether it is really gone.
    const left = (await service.positions()).find((p) => p.id === position.id);
    if (left) console.error(`position ${left.id} still has ${left.quantity} units`);
    else { session.warning = undefined; console.log('the position is closed'); }
  } finally {
    if (session.warning) { console.error(session.warning); process.exitCode = 1; }
  }
  signal.throwIfAborted();
});
