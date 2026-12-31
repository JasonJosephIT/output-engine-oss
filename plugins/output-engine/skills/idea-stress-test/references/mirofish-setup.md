# MiroFish: one-time local setup

The hosted mirofish.my has no public API, so the skill drives a self-hosted MiroFish backend
(github.com/666ghj/MiroFish, AGPL-3.0) on this Mac. The user does these steps once; Claude may run
the commands with them, but never creates accounts or keys for them.

## What the user needs

- Docker Desktop (easiest), or the toolchain MiroFish's README lists for running from source.
- An LLM provider that speaks the OpenAI API. OpenRouter works: base URL
  `https://openrouter.ai/api/v1`, key = the `OPENROUTER_API_KEY` already in
  `~/.config/output-engine/keys.env`.
- A free Zep Cloud key (memory graph). **The user signs up at app.getzep.com and creates the key
  themselves.**

## Steps

1. Clone and copy the example env file:
   ```sh
   git clone https://github.com/666ghj/MiroFish.git ~/MiroFish
   cd ~/MiroFish && cp .env.example .env && chmod 600 .env
   ```
2. Edit `~/MiroFish/.env`:
   ```
   LLM_API_KEY=<OpenRouter key>
   LLM_BASE_URL=https://openrouter.ai/api/v1
   LLM_MODEL_NAME=<an OpenRouter model id the user picks>
   ZEP_API_KEY=<the user's Zep key>
   ```
   Delete the `LLM_BOOST_*` lines unless the user wants a second, faster model (MiroFish expects
   them absent when unused). If the user asks Claude to fill in the OpenRouter key, do it without
   echoing it:
   ```sh
   set -a; . ~/.config/output-engine/keys.env; set +a
   sed -i '' '/^LLM_API_KEY=/d' ~/MiroFish/.env && printf 'LLM_API_KEY=%s\n' "$OPENROUTER_API_KEY" >> ~/MiroFish/.env
   ```
   Never paste the key into the chat, the project folder or a command line argument.
3. Start it:
   - Docker: `cd ~/MiroFish && docker compose up -d` (backend on port 5001, web UI on 3000);
   - from source: `cd ~/MiroFish && npm run setup:all && npm run dev`.
4. Check: `node "<skill-dir>/scripts/mirofish.mjs" health` from the project directory. If MiroFish runs
   on another address, set `"mirofish_url"` in the project's `engine.json`.

## Costs and limits

Every active agent in every round is an LLM call on the OpenRouter account, and graph building uses
Zep's quota. Cost grows with agents × rounds: start with the default quick run (one platform, 14
rounds). The simulated clock starts at 00:00 and each round is one hour (`minutes_per_round` 60);
agents act only in their `active_hours` (about 07–23), so the night rounds are empty and free, and
a run of fewer than 10 rounds usually ends before anyone acts. The MiroFish authors suggest staying
under 40 rounds for a first try.

MiroFish answers in the language of the `Accept-Language` header (`en` or `zh`, the file names in
`~/MiroFish/locales`; anything else means Chinese). The script sends `en` unless `--lang` says
otherwise.

## If it will not start

- `docker compose logs -f` (or the `npm run dev` console) shows missing keys at startup.
- A graph build that fails at once usually means `ZEP_API_KEY` is missing or wrong.
- An ontology step that fails usually means the LLM settings are wrong (base URL, model id, key).

Until it runs, use the manual fallback in `SKILL.md`: upload `seed.md` and paste `requirement.txt`
at mirofish.my.
