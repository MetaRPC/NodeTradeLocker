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
 * Signs in, connects, runs `work(account, signal)` and always disconnects, also after an error.
 * Ctrl+C (or SIGTERM) aborts the signal: the program stops at its next step and still disconnects. Without such a handler Node.js would end at
 * once, skip every `finally`, and the connection would stay open and billed.
 */
async function run(work) {
  // The API key comes from MRPC_API_KEY. Without one this is a trial of about 15 minutes.
  const account = new TradeLockerAccount({ grpcServer: process.env.MRPC_SERVER });
  if (account.isTrial) console.log('No MRPC_API_KEY: this is a short trial.');
  const stop = new AbortController();
  const { signal } = stop;
  const interrupt = () => { console.log(signal.aborted ? 'Already stopping, please wait...' : 'Stopping...'); stop.abort(); };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'].filter((s) => process.platform === 'win32' || s !== 'SIGBREAK');
  for (const s of signals) process.on(s, interrupt);
  // `| head` or a closed terminal breaks the output. That must not end the program before it has disconnected.
  for (const out of [process.stdout, process.stderr]) out.on('error', () => stop.abort());
  try {
    await signIn(account, signal);
    signal.throwIfAborted();
    const chosen = await choose(account.accounts, signal);
    signal.throwIfAborted();
    await account.connect(chosen.accountId, undefined, { signal });
    signal.throwIfAborted();
    await work(account, signal);
  } catch (e) {
    if (signal.aborted && e.code !== 'TRADE_OUTCOME_UNKNOWN') console.error('Stopped.');
    else console.error(e.code ?? e.name, e.message);
    process.exitCode = 1;
  } finally {
    // An open connection is billed until it is disconnected.
    for (const id of await account.disconnectAll()) {
      process.exitCode = 1;
      console.error(`WARNING: connection ${id} could not be closed. It may still be open and billed until you disconnect it.`);
    }
    account.close();
    for (const s of signals) process.removeListener(s, interrupt); // only now: a second Ctrl+C must not skip the disconnect
  }
}

module.exports = { run };
