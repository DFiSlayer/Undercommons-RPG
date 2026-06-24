# Group Chat with Claude

A real multi-user chat app: several people, each on their own device/browser,
join the same room and talk together — with a shared Claude agent that sees
the whole group conversation and can join in.

## How it works

- **Express** serves the web page and a couple of HTTP routes (create room / fetch room history).
- **Socket.io** handles real-time sync — when anyone sends a message, everyone else in the room gets it instantly, no refresh needed.
- **db.js** stores rooms, messages, and participants in a local `data.json` file (zero setup, no database server required). Swap this for Postgres/SQLite later if you outgrow it — the function signatures are designed to make that swap easy.
- **agent.js** formats the whole room's message history into a labeled transcript (`Alice: ...`, `Bob: ...`) and sends it to Claude, so the model can address people by name and follow the group conversation rather than just replying 1:1.

### When does Claude respond?
Each room has a mode, changeable from the dropdown in the header:
- **@mentioned** (default) — Claude only replies when someone types `@claude`
- **Always** — Claude replies after every human message
- **Paused** — Claude never replies automatically

## Campaign mode (Nephilim TTRPG with Claude as Game Master)

Check "This is a TTRPG campaign" when creating a room to turn the agent into a Game Master running the **Nephilim** ruleset specifically — not generic D&D. This changes a few things:

- **Real Nephilim mechanics baked into the GM's prompt** — the five core stats (Body D8, Reflex D6, Soul D10, Mind D10, Ego D12, including the Id/Superego/Discipline split), the difficulty ladder, the roll-resolution rules, the kishōtenketsu Spiral scene structure, S.I.N.S., Threat Tiers, Kinship Bonding (Familiars/Contractors/Allies), V.I.B.E., and the Threads/Blooms progression system are all summarized for the model so it runs the actual system instead of improvising generic fantasy rules. See `NEPHILIM_RULES_DIGEST` in `agent.js` if you want to edit or expand this further — it's a condensed digest sized for reliable use with Claude, not the complete 12-document rulebook, but it covers substantially more than a quick mechanical summary.
- **Stat-based dice rolling** — type `/roll body`, `/roll reflex`, `/roll soul`, `/roll mind`, or `/roll ego` and it automatically rolls the correct die for that stat (Body/Reflex/Soul roll twice and keep the higher result, per the real rules; Mind/Ego are single rolls). Add a modifier like `/roll ego+2` for Discipline or situational bonuses. Raw dice notation (`/roll 2d10kh1`) still works too.
- **Full automated character creation** — click "Roll New Character" or type `/character` and the entire creation pipeline runs instantly with real dice: Heritage Ratio, Birth Realm, Kingdom Heritage rolls, Physical Traits, Social Class, Upbringing Quality, Kingdom Acceptance, Power Manifestation (BMN), Element Roll, and all five stats with every kingdom/trait modifier applied. The full roll-by-roll breakdown posts to the chat so everyone can see exactly how the numbers came out, and the sheet saves automatically. See `character_creation.js` for the implementation — it's a faithful mechanical translation of Parts 1-4 of `CHARACTERCREATION.pdf`. Narrative choices the rules explicitly leave to the player (trait appearance/flavor, which kingdom to pick on an Acceptance tie, V.I.B.E. answers, name) aren't decided by the dice — fill those in afterward via the "My Character" panel.
- **Character sheets** — each player's "My Character" panel captures kingdom heritage/element, heritage ratio, current/max Health, the five core stats, V.I.B.E. (Voice/Itch/Beef/Echo), and inventory. The GM references all of this when narrating outcomes.
- **Persistent world state** — each campaign room tracks a setting description, known NPCs, active plot threads, and locations.
- **Cost control for long campaigns** — only the most recent ~30 messages are sent to Claude on each turn. Older history is folded into a running summary (regenerated automatically every 20 messages) so a months-long campaign doesn't cause unbounded growth in API cost. See `agent.js` (`RECENT_MESSAGE_WINDOW`, `SUMMARIZE_EVERY_N_MESSAGES`) to tune this.

**Note on campaign state editing:** right now NPCs/plot threads/locations are seeded from the campaign premise and grow only through what the GM narrates — there's no in-app editor for them yet. If you want to hand-edit the world state directly, you can do so by editing `data.json`'s `campaigns` section while the server is stopped, or ask Claude to extend `server.js` with a small admin endpoint for it.

**Note on rules fidelity:** `NEPHILIM_RULES_DIGEST` is still a digest, not the complete ruleset — it doesn't cover full character creation mechanics, the full Elemental Ability Framework, NPC Bonding (the single-player-focused cousin of Kinship Bonding), or each of the eight Kingdoms' individual deep-dive flavor in detail. For mechanics it doesn't cover, the GM will improvise in the spirit of what's there. Expand the digest with more detail from your source PDFs any time — Claude reliably handles a notably larger reference than a small local model would.

## Running it locally (with Anthropic's Claude API)

1. **Install dependencies:**
   ```
   npm install
   ```
2. **Set up your `.env` file:**
   ```
   cp .env.example .env
   ```
   Open `.env` and set `ANTHROPIC_API_KEY` to a real key from https://console.anthropic.com/settings/keys. This is a separate account/billing setup from a Claude.ai subscription — the console needs its own payment method and some credit loaded, or requests fail with a billing error.
3. **Start the server:**
   ```
   npm start
   ```
4. Open `http://localhost:3000` in your browser, create a room, and open the same URL in a second tab to confirm two "people" can chat and the agent responds.

**Cost:** see the cost discussion from setup — roughly a few dollars a month for casual use with `@mention` mode; more if a group is large and active with "always reply" mode on. Prompt caching can reduce this further for fast-moving sessions (ask Claude to wire this in if it matters to you).

## Running it locally with a free local model instead (LM Studio)

If you'd rather not pay per message, this app can also run against a model in **LM Studio** on your own PC, no API key or billing required. The tradeoff: a small local model (e.g. a 3B-parameter model on a CPU-only laptop) noticeably struggles with this system's interlocking mechanics, tone, and long-horizon continuity compared to Claude — see the cost/quality conversation in this README's history, or just ask Claude directly about the tradeoff.

To switch: in `agent.js`, change the client setup back to:
```js
const anthropic = new Anthropic({
  baseURL: process.env.LMSTUDIO_BASE_URL || 'http://localhost:1234',
  apiKey: 'lmstudio',
});
```
and set `MODEL` to read from an `LMSTUDIO_MODEL` env var instead of `ANTHROPIC_MODEL`. In LM Studio: load a model, go to the Developer/Server tab, click **Start Server** (default port 1234), and use the exact model id shown there. Raise the context length in LM Studio's model settings to at least 8K–16K tokens, since this campaign's system prompt alone runs a few thousand tokens.

## Deploying so others can actually join from anywhere

`localhost` only works on your own machine. To let people elsewhere join, deploy to a host like Render.com or Railway.app (both have free tiers):

1. Push this folder to a GitHub repo.
2. Create a new "Web Service" on Render (or a project on Railway), connect your repo.
3. Build command: `npm install`. Start command: `npm start`.
4. Add `ANTHROPIC_API_KEY` as an environment variable in the host's dashboard.
5. Deploy — share `https://your-app.onrender.com/?room=<code>` with whoever you want in the chat.

**Notes:**
- Free tiers often "sleep" after inactivity and take a few seconds to wake up on the first request — fine for casual use.
- `data.json` is written to local disk. On most free hosting tiers the filesystem is ephemeral (wiped on redeploy), fine for a demo but not for long-term campaign history. Swap in a real database for anything long-lived.
- Never commit your `.env` file or API key to a public repo — `.gitignore` already excludes it.

## File overview

```
server.js     — Express + Socket.io server, the main entry point
agent.js      — builds the transcript/GM context and calls the Claude API
character_creation.js — automated Nephilim character creation pipeline (real dice, all modifiers)
db.js         — JSON-file persistence (rooms, messages, participants, campaign state, character sheets)
dice.js       — dice notation parser and roller (real randomness via Node crypto)
public/index.html — the entire frontend (HTML/CSS/JS, no build step needed)
```
