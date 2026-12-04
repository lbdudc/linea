import type { Command } from './types.js';
import { commandNamed } from './lookup.js';

/**
 * One way to say what you are managing: every noun (`line`, `product`, `module`, `metamodel`) answers to the same verbs where they
 * mean something for it (`list show new delete check open`, and what is of the one: `line add`, `product features`, `module publish`).
 * The bare verbs (`check`, `open`, `get`, `push`, `status`, `generate`) are shortcuts that act on where you are; these are the same
 * commands with the noun said, so nothing has to be guessed from the folder. They only forward: the work is in the command behind.
 */
interface Forward {
  name: string;
  to: string;
  summary: string;
  usage: string;
  examples?: string[];
}

const FORWARDS: Forward[] = [
  { name: 'line check', to: 'check', summary: 'Check that the line’s modules fit together', usage: 'line check', examples: ['line check'] },
  { name: 'line open', to: 'open', summary: 'Open the line in your editor, with its modules', usage: 'line open [line] [--web|--repo|--folder]' },
  { name: 'line get', to: 'get', summary: 'Bring a line (by name or repository) and its products, or update them', usage: 'line get [line[:product] | gitlab:group/project | https://host/group/project] [--products all|none|a,b] [--dir folder]' },
  { name: 'line push', to: 'push', summary: 'Check and send the line’s changes as a merge request', usage: 'line push [-m message] [--direct]' },
  { name: 'line status', to: 'status', summary: 'Where the line and its products stand against LINEA', usage: 'line status [--fetch]' },
  { name: 'product check', to: 'check', summary: 'Check that a product’s features and models fit its line', usage: 'product check [product]' },
  { name: 'product open', to: 'open', summary: 'Open a product in your editor', usage: 'product open [product] [--web|--repo|--folder]' },
  { name: 'product generate', to: 'generate', summary: 'Derive a product here, or on LINEA with --remote', usage: 'product generate [product] [--preview dir] [--zip file] [--remote]' },
  { name: 'product push', to: 'push', summary: 'Check and send the product’s changes as a merge request', usage: 'product push [-m message] [--direct]' },
  { name: 'product status', to: 'status', summary: 'Where the product stands against LINEA', usage: 'product status [--fetch]' },
  ...(['module', 'metamodel'] as const).flatMap((kind): Forward[] => [
    { name: `${kind} open`, to: 'open', summary: `Open a ${kind} in your editor`, usage: `${kind} open [name] [--web|--repo|--folder]` },
    { name: `${kind} get`, to: `${kind} clone`, summary: `Get a ${kind} of the git host to change it, by name or by location`, usage: `${kind} get <name|gitlab:group/project|github:owner/repo> [--dir folder]`, examples: [`${kind} get ${kind === 'module' ? 'map-viewer-component' : 'datamodel'}`] },
  ]),
];

/** The forwarding commands, made from the commands that exist (they take their arguments, flags and where they work). */
export function nounCommands(existing: readonly Command[]): Command[] {
  const byName = new Map(existing.map((c) => [c.name, c]));
  return FORWARDS.flatMap((f) => {
    const target = byName.get(f.to);
    if (!target) return [];
    const forward: Command = {
      name: f.name,
      summary: f.summary,
      usage: f.usage,
      ...(f.examples ? { examples: f.examples } : {}),
      ...(target.where ? { where: target.where } : {}),
      ...(target.requiresAuth ? { requiresAuth: true } : {}),
      ...(target.cancellable ? { cancellable: true } : {}),
      ...(target.arg ? { arg: target.arg } : {}),
      ...(target.flags ? { flags: target.flags } : {}),
      run: (ctx) => commandNamed(f.to).run(ctx),
    };
    return [forward];
  });
}
