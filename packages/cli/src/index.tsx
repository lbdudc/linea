#!/usr/bin/env bun
import pkg from '../package.json';

const args = process.argv.slice(2);



if (args.length === 1 && (args[0] === '--version' || args[0] === '-v')) {
  process.stdout.write(`linea ${pkg.version}\n`);
  process.exit(0);
}

if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
  // the same text as `linea help`, so there is one to keep right
  const { runShell } = await import('./shell.js');
  process.exit(await runShell(['help']));
}

if (args[0] === 'credential') {
  // git asks for the token of the host (see core/credentialHelper.ts): no window, no sign-in, nothing else on stdout
  const { credentialHelper, renewFromServer, traceHelper } = await import('./core/credentialHelper.js');
  const request = await Bun.stdin.text();
  if (args[1] === 'get') await renewFromServer();
  const answer = credentialHelper(args[1], request);
  traceHelper(args[1], request, answer); // with LINEA_DEBUG=1: a line in ~/.linea/credential.log, to tell whether git asked at all
  process.stdout.write(answer);
  process.exit(0);
}

if (args.length > 0) {
  // one command, no window
  const { runShell } = await import('./shell.js');
  process.exit(await runShell(args));
}

const { runInteractive } = await import('./interactive.js');
await runInteractive();
