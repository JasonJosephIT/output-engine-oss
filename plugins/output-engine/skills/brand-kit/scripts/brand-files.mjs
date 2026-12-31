#!/usr/bin/env node
// The org's brand file registry, brand-kit/brand-files.json. Run from the org folder, its brand-kit/ or a campaign.
//   brand-files.mjs intake <file>... | --from <dir> [--match <text>]  --kind logo|photo|visual|destination|product
//     [--id <slug>] [--destination <slug>] [--product <slug>] [--tags a,b] [--alt "<text>" [--alt-locale en]]
//     [--rights owned|licensed|client-supplied|ai-generated|unknown] [--holder <name>] [--license "<text>"] [--expires YYYY-MM-DD]
//     [--people none|fictional-ai|real-consented|real-unconsented|unknown] [--consent <ref>] [--upload-ok yes|no]
//     [--origin shoot|stock|client|generated|unknown] [--tool <name>] [--model <name>] [--record <path>]
//     [--never paid,organic,landing,print,flow] [--notes "<text>"] [--replace] [--dry-run]
//   brand-files.mjs status [--kind k] [--destination d] [--tag t] [--id id]
//   brand-files.mjs approve <id>... --by <name>
//   brand-files.mjs block <id>... --reason "<why>"
// Prints JSON; one-line reason on stderr and exit 1 on a refusal. No network.
import { parseArgs } from 'node:util';
import { main, print } from '../../../lib/common.mjs';
import { approve, block, describe, intake, kitFor, load } from '../../../lib/brand-files.mjs';

main(async () => {
  const [cmd, ...rest] = process.argv.slice(2);
  const str = { type: 'string' };
  const { values: o, positionals } = parseArgs({ args: rest, allowPositionals: true, options: {
    from: str, match: str, kind: str, id: str, destination: str, product: str, tags: str, tag: str, alt: str, 'alt-locale': str,
    rights: str, holder: str, license: str, expires: str, people: str, consent: str, 'upload-ok': str, origin: str,
    tool: str, model: str, record: str, never: str, notes: str, by: str, reason: str,
    replace: { type: 'boolean' }, 'dry-run': { type: 'boolean' } } });
  if (cmd === 'intake') return print(intake(process.cwd(), positionals, o));
  if (cmd === 'approve') return print(approve(process.cwd(), positionals, o.by));
  if (cmd === 'block') return print(block(process.cwd(), positionals, o.reason));
  if (cmd === 'status') {
    const kit = kitFor();
    if (!kit) throw new Error('no brand-kit/ folder found here or above');
    const files = load(kit).files.filter((r) => (!o.kind || r.kind === o.kind) && (!o.destination || r.destination === o.destination)
      && (!o.tag || (r.tags ?? []).includes(o.tag)) && (!o.id || r.id === o.id)).map((r) => describe(r, kit));
    const counts = Object.fromEntries(['ready', 'candidate', 'never-flow', 'blocked'].map((k) => [k, files.filter((f) => f.state === k).length]));
    return print({ kit, counts, files });
  }
  throw new Error('usage: brand-files.mjs intake | status | approve | block (see the header of brand-files.mjs)');
}, 'brand files');
