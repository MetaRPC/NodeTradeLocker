// Opens a small market position on a DEMO account, protects it and closes it: node examples/trading.js
const { TradeLockerService, TradeLockerSugar, TradeOutcomeUnknownError } = require('../src/index.js');
const { run } = require('./connection.js');

run(async (account) => {
  const service = new TradeLockerService(account);
  const sugar = new TradeLockerSugar(service);
  const symbol = await service.symbol(process.env.SYMBOL || 'EURUSD');
  const units = symbol.minQuantity ?? '1000';

  // 1. Buy, wait for the result, find the position.
  let result;
  try {
    result = await sugar.buyMarketAndWait(symbol.name, units);
  } catch (e) {
    if (e instanceof TradeOutcomeUnknownError) console.error(`WARNING: the outcome of buy ${e.clientRequestId} is unknown. A position may be open. Check your account. Do not just buy again.`);
    throw e;
  }
  const { command, position } = result;
  console.log(`buy ${command.clientRequestId}: ${command.state} ${command.errorCode}`);
  if (command.state === 'REJECTED' || command.state === 'EXPIRED_BEFORE_DISPATCH') return;
  if (!position) {
    console.error(`WARNING: no position was found for buy ${command.clientRequestId} (${command.state}). A position may still be open. Check your account.`);
    process.exitCode = 1;
    return;
  }
  console.log(`position ${position.id}: asked for ${units}, got ${position.quantity}`);

  // 2. Protect it: a stop loss 5 % below the price.
  try {
    const { bid } = await service.quote(symbol.name);
    const stopLoss = (Number(bid ?? position.price) * 0.95).toFixed(symbol.digits || 5);
    const protectedBy = await service.waitForResult(await sugar.protect(position.id, { stopLoss }), { timeoutMs: 15_000 });
    console.log(`stop loss ${stopLoss}: ${protectedBy.state} ${protectedBy.errorCode}`);
  } catch (e) {
    console.error('The stop loss could not be set:', e.code ?? e.name, e.message);
  }

  // 3. Close it and look whether it is really gone.
  try {
    const closed = await service.waitForResult(await sugar.close(position.id));
    console.log(`close: ${closed.state} ${closed.errorCode}`);
  } catch (e) {
    console.error('close:', e.code ?? e.name, e.message);
  }
  const left = (await service.positions()).find((p) => p.id === position.id);
  if (left) {
    console.error(`WARNING: position ${left.id} is still open with ${left.quantity} units. Close it yourself.`);
    process.exitCode = 1;
  } else console.log('the position is closed');
});
