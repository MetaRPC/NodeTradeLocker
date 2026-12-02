// Signs in with settings from environment variables, lets you choose a demo account, and always disconnects at the end.
const readline = require('node:readline/promises');
const { TradeLockerAccount } = require('../src/index.js');

function need(name) {
  if (!process.env[name]) throw new Error('Set the environment variable ' + name);
  return process.env[name];
}

async function signIn(account, signal) {
  await account.authenticateWithPassword(need('TRADELOCKER_EMAIL'), need('TRADELOCKER_PASSWORD'), need('TRADELOCKER_SERVER'), { signal });
}

/** Shows the accounts and asks for one. Live accounts are refused. */
async function choose(accounts, signal) {
  if (accounts.length === 0) throw new Error('This sign-in has no accounts.');
  accounts.forEach((a, i) => console.log(`${i + 1}: ${a.accountNumber} ${a.name} ${a.currency} ${a.live ? 'LIVE' : 'demo'}`));
  const input = readline.createInterface({ input: process.stdin, output: process.stdout });
  const closed = new Promise((_, reject) => input.once('close', () => reject(new Error('No account was chosen.'))));
  let answer;
  try { answer = await Promise.race([input.question('Which account (number in this list)? ', { signal }), closed]); } finally { closed.catch(() => {}); input.close(); }
  const chosen = /^\d+$/.test(answer.trim()) ? accounts[Number(answer) - 1] : undefined;
  if (!chosen) throw new Error('No such account in the list.');
  if (chosen.live) throw new Error('This is a live account. The examples use demo accounts only.');
  return chosen;
}

/**
 * Signs in, connects, runs `work(account, signal, session)` and always disconnects, also after an error.
 *
 * Ctrl+C (or SIGTERM) aborts the signal: the program stops at its next step and still disconnects. Without such a handler Node.js would end at
 * once, skip every `finally`, and the connection would stay open and billed.
 *
 * A closed window (SIGHUP) leaves only a few seconds. Windows ends the program about 5 seconds later, whatever it does. Then the warnings are printed
 * first. Then `session.close` (close the position) runs, and the disconnect starts when that is answered, or after 2 seconds. It all takes at most
 * 4 seconds. (A disconnect that overtakes a waiting close would make the service refuse the close.)
 * `session.warning` is the warning that holds at the moment.
 */
async function run(work) {
  // The API key comes from MRPC_API_KEY. Without one this is a trial of about 15 minutes.
  const account = new TradeLockerAccount({ grpcServer: process.env.MRPC_SERVER });
  if (account.isTrial) console.log('No MRPC_API_KEY: this is a short trial.');
  const session = { warning: undefined, close: undefined };
  const stop = new AbortController();
  const { signal } = stop;
  let hard = false, connecting = false;
  const interrupt = () => { console.log(signal.aborted ? 'Already stopping, please wait...' : 'Stopping...'); stop.abort(); };
  const windowClosed = () => {
    if (hard) return;
    hard = true;
    stop.abort();
    if (session.warning) console.error(session.warning);
    for (const id of account.connectionIds) console.error(`WARNING: connection ${id} may still be open and billed until you disconnect it.`);
    if (connecting) console.error('WARNING: a connection may still be open and billed.');
    setTimeout(() => process.exit(1), 4000);
    const close = Promise.resolve(session.close?.()).then((c) => c && console.log(`close: ${c.state}`), (e) => console.error('close:', e.code ?? e.name));
    const disconnect = Promise.race([close, new Promise((r) => setTimeout(r, 2000))]).then(() => account.disconnectAll({ timeoutMs: 1800 })).then((failed) => console.log(failed.length ? 'not disconnected' : 'disconnected'));
    Promise.allSettled([close, disconnect]).then(() => process.exit(1));
  };
  const signals = ['SIGINT', 'SIGTERM', 'SIGBREAK'].filter((s) => process.platform === 'win32' || s !== 'SIGBREAK');
  for (const s of signals) process.on(s, interrupt);
  process.on('SIGHUP', windowClosed);
  // `| head` or a closed terminal breaks the output. That must not end the program before it has disconnected.
  for (const out of [process.stdout, process.stderr]) out.on('error', () => stop.abort());
  try {
    await signIn(account, signal);
    signal.throwIfAborted();
    const chosen = await choose(account.accounts, signal);
    signal.throwIfAborted();
    connecting = true;
    await account.connect(chosen.accountId, undefined, { signal });
    connecting = false;
    signal.throwIfAborted();
    await work(account, signal, session);
  } catch (e) {
    if (signal.aborted && e.code !== 'TRADE_OUTCOME_UNKNOWN') console.error('Stopped.');
    else console.error(e.code ?? e.name, e.message);
    process.exitCode = 1;
  } finally {
    // An open connection is billed until it is disconnected. After a closed window that is already being done.
    for (const id of hard ? [] : await account.disconnectAll()) {
      process.exitCode = 1;
      console.error(`WARNING: connection ${id} could not be closed. It may still be open and billed until you disconnect it.`);
    }
    if (!hard) {
      account.close();
      for (const s of signals) process.removeListener(s, interrupt); // only now: a second Ctrl+C must not skip the disconnect
      process.removeListener('SIGHUP', windowClosed);
    }
  }
}

module.exports = { run };
