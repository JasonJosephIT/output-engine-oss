#!/usr/bin/env node
// The spend gate for agents: reserve the worst case before a paid call, settle the actual after.
// The engine sets OE_SPEND_LEDGER, OE_JOB and OE_RUN for every run; the cap is spend.json beside the ledger.
//   oe-spend.mjs reserve <usd> <provider> [note]   prints { id }; exit 4 when refused
//   oe-spend.mjs settle <id> <actual usd>
//   oe-spend.mjs status                            prints { cap, spent, reserved }
import { main, print, reserve, settle, spent } from '../lib/common.mjs';

main(async () => {
  const { OE_SPEND_LEDGER: ledger, OE_JOB, OE_RUN } = process.env;
  if (!ledger) throw new Error('OE_SPEND_LEDGER is not set: run this inside an engine job');
  const [cmd, a, b, note] = process.argv.slice(2);
  if (cmd === 'reserve') print({ id: reserve({ ledger, usd: Number(a), provider: b,
    job: OE_JOB ?? null, run: OE_RUN ? Number(OE_RUN) : null, note: note ?? null }) });
  else if (cmd === 'settle') { settle({ ledger, id: a, usd: Number(b) }); print({ ok: true }); }
  else if (cmd === 'status') print(spent(ledger));
  else throw new Error('usage: oe-spend.mjs reserve <usd> <provider> [note] | settle <id> <usd> | status');
}, 'spend gate');
