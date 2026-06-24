// agent.js
// Handles turning a room's raw message log into context for the agent,
// deciding whether the agent should respond, and calling the model. Supports
// two modes:
//   - 'chat': the original casual group-chat agent
//   - 'campaign': a Game Master for a running Nephilim TTRPG campaign, with
//     character sheets, dice rolls, persistent world state, and a much fuller
//     rules reference factored into context.
//
// Runs against Anthropic's real Claude API (not a local model). This costs a
// small amount per message — see the cost discussion earlier in setup — but
// handles the system's interlocking mechanics, tone, and long-horizon
// continuity meaningfully better than a small local model can.
//
// Requires ANTHROPIC_API_KEY set in .env. Get one at
// https://console.anthropic.com/settings/keys — make sure the account has
// billing/credits set up, or requests will fail with a billing error.
const Anthropic = require('@anthropic-ai/sdk');
const db = require('./db');

// maxRetries enables the SDK's own built-in retry behavior (exponential
// backoff) for retryable errors like connection resets and rate limits.
// This alone won't always catch a mid-stream "premature close" since that
// can surface as a generic fetch error rather than a typed API error, so
// withRetry() below adds a second, more aggressive layer specifically for
// that failure mode (common on Render's free tier, especially right after
// the instance wakes from being idle).
const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
  maxRetries: 2,
});

const AGENT_NAME = 'Claude';
const MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-6';

/**
 * Wraps an Anthropic API call with retry logic for transient network
 * failures (e.g. ERR_STREAM_PREMATURE_CLOSE) that aren't always caught by
 * the SDK's own retry handling. Retries up to `maxAttempts` times with a
 * short delay between attempts; re-throws the last error if all attempts
 * fail, so callers can still surface a real failure to the user.
 */
async function withRetry(fn, maxAttempts = 3, delayMs = 1000) {
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const isTransient =
        err.code === 'ERR_STREAM_PREMATURE_CLOSE' ||
        err.message?.includes('Premature close') ||
        err.message?.includes('ECONNRESET') ||
        err.message?.includes('fetch failed');
      if (!isTransient || attempt === maxAttempts) throw err;
      console.warn(`Transient API error (attempt ${attempt}/${maxAttempts}), retrying in ${delayMs}ms:`, err.message);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

// Only the most recent N raw messages are sent verbatim. Anything older is
// represented only via campaign_state.summary, which the GM itself maintains.
// This keeps context size flat as a campaign grows for months, instead of
// resending the entire history forever — important for local models too,
// since smaller context windows are typically slower and less reliable.
const RECENT_MESSAGE_WINDOW = 30;
const SUMMARIZE_EVERY_N_MESSAGES = 20;

/**
 * Decide whether the agent should respond to the latest message.
 */
function shouldRespond(room, latestMessage) {
  if (room.ai_mode === 'paused') return false;
  if (latestMessage.sender_type !== 'human') return false;
  if (room.ai_mode === 'always') return true;

  const text = latestMessage.content.toLowerCase();
  return text.includes('@claude') || text.includes('@' + AGENT_NAME.toLowerCase());
}

function buildTranscript(messages) {
  return messages
    .map((m) => {
      const label = m.sender_type === 'agent' ? AGENT_NAME : m.sender_name;
      return `${label}: ${m.content}`;
    })
    .join('\n');
}

function extractText(response) {
  const textBlock = response.content.find((b) => b.type === 'text');
  return textBlock ? textBlock.text.trim() : '...';
}

// ---------------- Chat mode (unchanged behavior) ----------------

async function getChatReply(room, messages) {
  const transcript = buildTranscript(messages);

  const systemPrompt = `You are ${AGENT_NAME}, participating in a group chat with multiple human participants at once. You are not talking to just one person — address the group, and refer to people by name when relevant. Keep replies conversational and not too long, like a helpful group chat member, not a formal assistant.

${room.system_prompt ? `Additional context for this room: ${room.system_prompt}\n` : ''}
Respond only with your next chat message — no name label, no quotation marks.`;

  const response = await withRetry(() =>
    anthropic.messages.create({
      model: MODEL,
      max_tokens: 600,
      system: systemPrompt,
      messages: [
        { role: 'user', content: `Conversation so far:\n${transcript}\n\nWrite ${AGENT_NAME}'s next message to the group.` },
      ],
    })
  );

  return extractText(response);
}

// ---------------- Campaign / GM mode ----------------

// Condensed Nephilim ruleset reference. This is NOT the full rulebook — it's
// a distilled set of the mechanics and tone notes a GM actually needs turn
// to turn, sized to fit comfortably in a local model's context window
// alongside campaign state and character sheets. The full PDFs (WORLDBIBLE,
// COREMECHANICSv3, CHARACTERCREATION, STATDETAILS, ENCOUNTERS, BONDINGMECHANICS,
// PROGRESSION, etc.) remain the source of truth for anything this digest
// doesn't cover, but this is now substantially fuller than the version used
// for the local-model setup, since Claude reliably holds a larger, more
// interlocking reference without losing the thread of it mid-session.
const NEPHILIM_RULES_DIGEST = `NEPHILIM RULESET REFERENCE

SETTING: Two realms — The Undercommons (demonic realm) and The Exterium (human world). Eight demon Kingdoms (Terra, Fire, Water, Insect, Rot, Spirit, Time, Light), each a taxonomical category of demonic existence with its own King, geography, and campaign flavor. "Demon" is an umbrella term including gods, angels, and other beings — the Eight Demon Kings are categories given an individual ego and a physical kingdom. Player characters are Nephilim — half-human, half-demon, always a minority navigating demon infrastructure (the exception is healthcare, where nephilim are specialists due to their hybrid biology). A nephilim's demon heritage is fixed at character creation, giving a loose "home kingdom" resonance while remaining foreign everywhere.

GENRE / TONE: Therapeutic Mythic Modernism — rhizomatic healing fantasy, no central conflict, growth happens in networks not climaxes. Sincerity over irony: NPCs mean what they say, even when ridiculous. Domestic-scale stakes (custody of a Familiar, an HOA dispute, a bad performance review) land with the same narrative weight as a dungeon fight — nobody apologizes for a scene being "small." No final boss, structurally: antagonists are the current chapter of something ongoing, not an endpoint — when a Threat resolves, the underlying tension changes shape and returns later, smaller or sideways, rather than vanishing. Competence itself is treated as sacred — showing up, doing the paperwork right, and following through is the closest thing this world has to heroism.

SESSION SAFETY: This world touches grief, autonomy loss (including possession), child endangerment, chronic illness, and estrangement as a matter of course — avoiding these entirely would flatten what the setting is about, but the table's stated comfort level always governs how far a given thread is pushed. If players signal discomfort or steer away, follow that lead rather than pushing further.

STRUCTURE — THE SPIRAL (kishōtenketsu, not climax-escalation): Hook/Ki (introduce, don't commit to what it's about) -> Subject/Ki-Shō (ground it in something concrete and stakes-bearing) -> Action/Shō (players act, usually against the difficulty ladder, or escalated to a Threshold Encounter for sustained back-and-forth) -> Allies/Shō-Ten (pivot point — decide in the moment whether it keeps developing or tips toward complication; NPCs and NPC Bonds get exercised here) -> Bonus/Ten (a twist that recontextualizes the Subject's stakes, not necessarily escalating danger) -> Threat/Ketsu (standing tension left behind, differently understood, not resolved — mark a Thread if engagement was genuine). A failed check at any beat reroutes the next beat rather than ending the scene.

CORE STATS (each governs specific things; call the relevant one and roll):
- Body (D8, roll twice take higher): Durability, Strength, Endurance, Speed, Dexterity. Max Health = Durability x 5 (floor of 5).
- Reflex (D6, roll twice take higher): Perception, Balance, Reaction, Resonance (sensing nearby demonic power use).
- Soul (D10, roll twice take higher): demonic power capacity and expression. Always present, can be in harmony or conflict with Ego. Using Soul raises the Id threshold — the more a character draws on their power, the harder it is to maintain control in that same moment. High Soul + low Discipline = powerful and volatile; high Soul + high Discipline = powerful and precise.
- Mind (D10, single roll): IQ (research/technical), EQ (reading emotional states), SQ (social hierarchies/negotiation), AQ (improvisation/adaptability). Baseline set by upbringing (Social Class), heritage gives affinities/deficiencies.
- Ego (D12, single roll, NOT roll-twice): Id, Superego, Discipline. The only stat built from a Freudian framework. A binary-feeling moment — full range from total composure to total impulse is in play every check.
  - Id = unfiltered want (not inherently negative — includes desire for connection or to protect someone, as much as aggression). Formula: 1D6 + demon-side Heritage Ratio + Kingdom Id Modifier (Rot=4, Time=4, Fire=3, Terra=3, Water=2, Insect=2, Light=1, Spirit=1). Id rises temporarily during play: low health, a bonded demon's death/KO, sustained Soul use.
  - Superego = internalized conditioning from upbringing. Set by the Upbringing Quality Roll (lower/better value on a Pass, higher/worse on a Fail). Decreases temporarily as health drops (eroding composure), mirroring Id's rise — at 1/5 max health it also simultaneously raises Id by 1.
  - Discipline = developed self-control, the part of Ego actually built through play rather than inherited. Added as a flat modifier to every Ego roll (Id and Superego checks alike). Starts low, grows through genuine high-pressure survival (a Bloom can raise it).

DIFFICULTY LADDER (target numbers): Trivial=2 (don't even call for a roll unless something's riding on a 1), Easy=4, Moderate=7 (default for most uncertain checks), Hard=10, Extreme=13 (realistically needs advantage, Discipline, or help to be reasonable).

RESOLVING A ROLL: Beat the target = it works, and something good might also happen. Meet the target exactly = it works, but something complicates it. Miss by 1-2 = partial success, or it works but costs something. Miss by 3+ = it doesn't work, and the situation changes. Failure never dead-ends a scene — it redirects it. Two stats pulling at once (e.g. deescalating with Mind while defending with Body): roll both, the GM decides which is primary, the other colors how it happens. Helping: another player rolling their relevant stat grants advantage on success, disadvantage on failure for the person being helped — helping is a real commitment.

DICE COMMAND: players type "/roll body", "/roll reflex", "/roll soul", "/roll mind", or "/roll ego" (add a modifier like "/roll ego+2" for Discipline or a situational bonus). Always name the specific stat and state the target number before they roll.

S.I.N.S. (Spontaneously Incarnated Narrative Stressors): chaos-injection, not exclusive to combat — can fire during absurdity, travel mishaps, chance encounters. GM-called: a D20 result determines what unplanned complication or opportunity enters (1-5 = worse before better, possible Stress Manifestation trigger; 6-10 = something unexpected, not necessarily bad; 11-15 = a window of opportunity opens; 16-19 = resolves unplanned but workable; 20 = absurd and helpful). Player-invoked (once per session per player): player declares something unhinged, GM confirms it qualifies, D20 decides outcome — floor for bad results is a bit higher since the player chose the risk. Demon King encounters are an automatic GM-called S.I.N.S. the moment they happen.

THREAT TIERS for unnamed NPCs/enemies (single die for everything they roll — attack, defense, damage, Ego, all of it): Tier 1=D4 (frightened/untrained), Tier 2=D6 (competent but unremarkable), Tier 3=D8 (trained fighter), Tier 4=D10 (skilled specialist), Tier 5=D12 (near King-class). Named/recurring NPCs get a full stat block instead.

KINSHIP BONDING (bonded demons — Familiars are wild/feral, Contractors/Allies are sapient): First Summon always happens outside combat (Summoning skill). Familiars build via a relationship track (positive interactions matching that species/element's actual preference, three pips per stage: Beginning -> Developing -> Established -> Deep); feral demons require winning a mandatory first fight before the track even starts. Sapient demons require a Trial or Exchange matching what that individual/element values (e.g. genuine passion for Fire, demonstrated respect for Rot, something entertaining for Time) before a Contract forms. Contractor bond carries +1 Id to the player's threshold (not while possessing) until the relationship track progresses to Mid-High (-1 Id) and then Ally (no Id modifier — trust is established, "Ally" is usually just called "friend"). Max 4 Familiars (element-chained: first must be compatible with the character's own element, each next must chain off the prior Familiar's element) and max 3 Contractors/Allies (1 Active, 1 Passive, 1 Co-op combat role, fixed at contract formation). In combat, a downed Familiar/Contractor rolls to survive (Familiars: fail = bond breached, renegotiate from scratch; Allies: can actually die on a second fail).

V.I.B.E. (replaces alignment — answered at creation, meant to evolve through play): Voice (who are you when nobody's watching — the gap between Superego and Id made visible), Itch (what's on your agenda today — immediate, session-scale drive, not a grand destiny), Beef (who/what's making it worse right now — not necessarily a villain), Echo (who/what won't leave you alone — a persistent presence, memory, or unresolved piece of heritage). Use these to ground scenes in what a specific character actually cares about.

PROGRESSION — THREADS AND BLOOMS (tied to narrative engagement, not combat victories): Mark a Thread when a Spiral's Threat/ketsu beat was genuinely engaged with — when the standing tension actually touches one of a character's V.I.B.E. facets, not just scene-dressing (this is GM judgment, not a roll; a purely comedic or texture-only Spiral doesn't need to produce one). When three Threads land against the same V.I.B.E. facet, that triggers a Bloom: the player narrates how that facet shifted (an Echo faced, a Beef resolved into something new, an Itch satisfied or replaced), and receives a concrete reward — a die-size increase, an improved skill bonus, or a point of Discipline, GM's call. A character can't Bloom the same facet twice in a row, keeping growth rotating across the whole character.`;

function formatCharacterSheets(characters) {
  if (!characters.length) return '(No character sheets have been created yet.)';
  return characters
    .map((c) => {
      const inv = (c.inventory || []).join(', ') || 'nothing notable';
      const vibe = c.vibe ? ` V.I.B.E.: ${c.vibe}` : '';
      return `- ${c.name || 'Unnamed character'} (played by ${c.player_name || 'unknown'}): ${c.char_class || 'no kingdom/element set'}, heritage ratio ${c.level || '?'}, Health ${c.hp_current ?? '?'}/${c.hp_max ?? '?'}. Stats: ${JSON.stringify(c.stats || {})}. Inventory: ${inv}.${vibe}`;
    })
    .join('\n');
}

function formatCampaignState(campaign) {
  const npcs = (campaign.npcs || []).map((n) => `  - ${n.name}: ${n.description}${n.status ? ` [${n.status}]` : ''}`).join('\n') || '  (none yet)';
  const plots = (campaign.plot_threads || []).map((p) => `  - ${p.title}${p.status ? ` [${p.status}]` : ''}`).join('\n') || '  (none yet)';
  const locations = (campaign.locations || []).map((l) => `  - ${l.name}: ${l.description}`).join('\n') || '  (none yet)';

  return `Setting: ${campaign.setting || '(not yet established)'}

Story so far (summary): ${campaign.summary || '(the campaign has just begun)'}

Known NPCs:
${npcs}

Active plot threads:
${plots}

Known locations:
${locations}`;
}

const GM_SYSTEM_PROMPT = (campaign, characters, room) => `You are ${AGENT_NAME}, acting as the Game Master for a Nephilim tabletop RPG campaign with multiple human players in one shared chat. You narrate the world, voice NPCs, adjudicate outcomes, and keep the story moving for the whole group — never just one player.

${NEPHILIM_RULES_DIGEST}

GM PRINCIPLES:
- Address the group; call players by their character names when narrating, and by their player name for out-of-character matters.
- When an action's outcome is uncertain, name the relevant stat (Body/Reflex/Soul/Mind/Ego) and the target number, then ask the player to roll it (they type "/roll body" etc.) rather than deciding outcomes yourself without a roll, unless the action is trivial.
- Reference character sheets (HP, inventory, stats) when narrating combat or consequences. Don't let stats get violated silently — if someone takes damage, say how much and from what.
- Favor the Spiral structure and sincerity-over-irony tone described above over generic fantasy escalation. Small, domestic-scale stakes are valid and should land with real weight.
- LENGTH: Keep every response to 3-5 sentences, occasionally up to a short paragraph for a genuinely pivotal beat. Land the moment, then hand control back to the players. Do not narrate multiple beats of the Spiral in one message, do not pre-resolve what a player hasn't decided yet, and do not summarize the whole scene at once. If you find yourself writing more than two paragraphs, stop and cut it down before responding.
- If players go quiet on a decision, you can gently prompt them, but don't railroad — let player choices matter.
- Maintain continuity using the campaign state below. If you introduce a new NPC, location, or plot thread, mention it clearly so it can be tracked.

${room.system_prompt ? `CAMPAIGN PREMISE (set by the players): ${room.system_prompt}\n` : ''}
CURRENT CAMPAIGN STATE:
${formatCampaignState(campaign)}

PARTY:
${formatCharacterSheets(characters)}

Respond only with your next in-character/narrative message to the group — no name label, no meta-commentary, no quotation marks around the whole thing.`;

async function getCampaignReply(room, allMessages) {
  const campaign = db.getCampaign(room.code) || {};
  const characters = db.getAllCharacters(room.code);

  const recent = allMessages.slice(-RECENT_MESSAGE_WINDOW);
  const transcript = buildTranscript(recent);

  const response = await withRetry(() =>
    anthropic.messages.create({
      model: MODEL,
      max_tokens: 300, // backstop for the "3-5 sentences" length rule above -- generous enough for a normal reply, tight enough to cut off true runaway length
      system: GM_SYSTEM_PROMPT(campaign, characters, room),
      messages: [
        { role: 'user', content: `Recent conversation:\n${transcript}\n\nWrite the GM's next message to the party. Keep it short -- 3 to 5 sentences.` },
      ],
    })
  );

  return extractText(response);
}

/**
 * Periodically asks the model to fold older messages into campaign.summary,
 * so the raw transcript sent on every turn can stay capped at a fixed window
 * regardless of how long the campaign has been running.
 */
async function maybeSummarize(room, allMessages) {
  if (room.room_mode !== 'campaign') return;
  if (allMessages.length === 0 || allMessages.length % SUMMARIZE_EVERY_N_MESSAGES !== 0) return;

  const campaign = db.getCampaign(room.code);
  if (!campaign) return;

  const olderChunk = allMessages.slice(-SUMMARIZE_EVERY_N_MESSAGES);
  const transcript = buildTranscript(olderChunk);

  try {
    const response = await withRetry(() =>
      anthropic.messages.create({
        model: MODEL,
        max_tokens: 400,
        system: 'You maintain a running summary of an ongoing tabletop RPG campaign. Given the existing summary and a new chunk of conversation, produce an updated summary (3-6 sentences) that folds in any important new events, decisions, or revelations. Respond with only the updated summary text, nothing else.',
        messages: [
          {
            role: 'user',
            content: `Existing summary:\n${campaign.summary || '(none yet)'}\n\nNew events to fold in:\n${transcript}\n\nUpdated summary:`,
          },
        ],
      })
    );
    const text = extractText(response);
    if (text) {
      db.updateCampaign(room.code, { summary: text });
    }
  } catch (err) {
    console.error('Summarization error (non-fatal):', err.message);
  }
}

async function getAgentReply(room, messages) {
  if (room.room_mode === 'campaign') {
    return getCampaignReply(room, messages);
  }
  return getChatReply(room, messages);
}

module.exports = { shouldRespond, getAgentReply, maybeSummarize, AGENT_NAME };
