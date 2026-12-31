#!/usr/bin/env node
// Where a cast sheet lives: the org's shared cast (<org>/cast/characters|props|settings/<slug>/) or, for an old
// campaign, the project's own characters/ assets/ settings/. Used by character-creation and asset-and-setting-creation.
//   cast.mjs where <characters|props|settings> <slug>   prints { kind, scope, base, dir, sheet, exists }:
//       an existing sheet where it is (the project's own first), a new one in the org's cast/ when there is an org
//   cast.mjs list                                       prints { org, cast, sheets: [{ kind, scope, slug, dir, sheet, status }] }
// Prints JSON. Reads only; the skill creates the folder.
import fs from 'node:fs';
import { castSheets, findCastRoot, findOrgRoot, main, print, resolveCastDir } from '../../../lib/common.mjs';

const status = (sheet) => fs.readFileSync(sheet, 'utf8').replace(/\r\n/g, '\n')
  .match(/^---\n([\s\S]*?)\n---/)?.[1].match(/^status:\s*["']?(\w+)/m)?.[1] ?? 'candidate';

main(async () => {
  const [cmd, kind, slug] = process.argv.slice(2);
  if (cmd === 'where') {
    if (!kind || !slug) throw new Error('usage: cast.mjs where <characters|props|settings> <slug>');
    return print(resolveCastDir(kind, { slug }));
  }
  if (cmd === 'list') return print({ org: findOrgRoot(), cast: findCastRoot(),
    sheets: castSheets().map((s) => ({ ...s, status: status(s.sheet) })) });
  throw new Error('usage: cast.mjs where <kind> <slug> | list');
}, 'cast');
