// server.js
require('dotenv').config();
const path = require('path');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { nanoid, customAlphabet } = require('nanoid');

const db = require('./db');
const agent = require('./agent');
const dice = require('./dice');
const characterCreation = require('./character_creation');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Short, readable room codes like "tiger-lake-92"
const roomCode = customAlphabet('abcdefghjkmnpqrstuvwxyz23456789', 6);

// ---- HTTP routes ----

// Create a new room
app.post('/api/rooms', (req, res) => {
  const { name, systemPrompt, mode } = req.body || {};
  const code = roomCode();
  db.createRoom({ code, name: name || 'Group Chat', systemPrompt: systemPrompt || '', mode });
  res.json({ code });
});

// Fetch room info + history (used on page load / reconnect)
app.get('/api/rooms/:code', (req, res) => {
  const room = db.getRoom(req.params.code);
  if (!room) return res.status(404).json({ error: 'Room not found' });
  const messages = db.getMessages(req.params.code);
  const participants = db.getParticipants(req.params.code);
  const response = { room, messages, participants };
  if (room.room_mode === 'campaign') {
    response.campaign = db.getCampaign(req.params.code);
    response.characters = db.getAllCharacters(req.params.code);
  }
  res.json(response);
});

// Fetch / update a single player's character sheet
app.get('/api/rooms/:code/characters/:clientId', (req, res) => {
  const room = db.getRoom(req.params.code);
  if (!room) return res.status(404).json({ error: 'Room not found' });
  const character = db.getCharacter(req.params.code, req.params.clientId);
  res.json({ character });
});

app.put('/api/rooms/:code/characters/:clientId', (req, res) => {
  const room = db.getRoom(req.params.code);
  if (!room) return res.status(404).json({ error: 'Room not found' });
  const sheet = req.body || {};
  const updated = db.upsertCharacter(req.params.code, req.params.clientId, sheet);
  io.to(req.params.code).emit('character_update', updated);
  res.json({ character: updated });
});

// Fallback: serve the SPA shell for any other route
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ---- Socket.io realtime layer ----
// Each browser tab joins a Socket.io "room" matching the chat room code.
// Anyone in that Socket.io room receives every broadcast for that chat room.

// Runs the full Nephilim character creation pipeline server-side with real
// dice (heritage ratio, kingdom rolls, traits, social class, upbringing,
// acceptance, power manifestation, element, and all five stats) instead of
// asking the player to execute each mechanical step by hand. The full roll
// log posts to the room like a visible dice roll would, and the resulting
// sheet is saved immediately so the GM can narrate around concrete results
// on its next turn. Callable from both the dedicated socket event and the
// "/character" chat command.
function runCharacterCreation(code, clientId, displayName) {
  const room = db.getRoom(code);
  if (!room) return;

  const result = characterCreation.createCharacter();
  const summary = characterCreation.formatCreationSummary(result);

  const rollMsg = {
    id: nanoid(),
    roomCode: code,
    senderType: 'human',
    senderName: displayName || 'Someone',
    content: `${displayName || 'Someone'} rolled a new character:\n${summary}`,
  };
  db.addMessage(rollMsg);
  io.to(code).emit('new_message', { ...rollMsg, createdAt: Date.now(), isRoll: true });

  const existing = db.getCharacter(code, clientId) || {};
  const stats = {
    BODY: result.stats.body.result,
    REFLEX: result.stats.reflex.result,
    SOUL: result.stats.soul.active ? result.stats.soul.result : 0,
    MIND: result.stats.mind.roll,
    EGO: result.stats.ego.roll,
  };
  const heritageSummary = `${result.kingdomHeritage.kingdoms.join('/')} heritage, Element: ${result.element ? result.element.element : 'dormant'}`;

  const updated = db.upsertCharacter(code, clientId, {
    ...existing,
    player_name: displayName,
    char_class: heritageSummary,
    level: result.heritageRatio.display,
    hp_current: result.stats.body.maxHealth,
    hp_max: result.stats.body.maxHealth,
    stats,
    stats_text: Object.entries(stats).map(([k, v]) => `${k.charAt(0) + k.slice(1).toLowerCase()} ${v}`).join(', '),
    creation_detail: result,
  });
  io.to(code).emit('character_update', updated);
}

io.on('connection', (socket) => {
  let currentRoom = null;
  let clientId = null;
  let displayName = null;

  socket.on('join', ({ roomCode: code, clientId: cid, displayName: name }) => {
    const room = db.getRoom(code);
    if (!room) {
      socket.emit('error_message', 'Room not found.');
      return;
    }
    currentRoom = code;
    clientId = cid;
    displayName = name;

    socket.join(code);
    db.upsertParticipant({ clientId: cid, roomCode: code, displayName: name });

    const participants = db.getParticipants(code);
    io.to(code).emit('participants_update', participants);

    // Let everyone else know someone joined
    socket.to(code).emit('system_message', `${name} joined the chat.`);
  });

  socket.on('send_message', async ({ roomCode: code, content }) => {
    if (!code || !content || !content.trim()) return;
    const room = db.getRoom(code);
    if (!room) return;

    const trimmed = content.trim();

    // Dice roll command: "/roll 1d20+5" — resolved locally with real
    // randomness and posted as a system-flavored message everyone sees,
    // rather than asking the AI to "decide" a number.
    if (trimmed.toLowerCase().startsWith('/roll')) {
      const notation = trimmed.slice(5).trim() || '1d20';
      const result = dice.rollDice(notation);
      const rollText = result.error
        ? result.error
        : `${displayName} rolled ${result.notation}: ${result.detail}`;

      const rollMsg = {
        id: nanoid(),
        roomCode: code,
        senderType: 'human',
        senderName: displayName || 'Someone',
        content: rollText,
      };
      db.addMessage(rollMsg);
      io.to(code).emit('new_message', { ...rollMsg, createdAt: Date.now(), isRoll: true });

      // Roll results still count as a message the GM might want to react to,
      // so fall through to the normal agent-trigger check below using this
      // message as the "latest" one.
    } else if (trimmed.toLowerCase().startsWith('/character')) {
      // Chat-command shortcut for the same full character creation pipeline
      // the "Roll New Character" button triggers — handy for players who'd
      // rather type than click.
      runCharacterCreation(code, clientId, displayName);
      return;
    } else {
      const humanMsg = {
        id: nanoid(),
        roomCode: code,
        senderType: 'human',
        senderName: displayName || 'Someone',
        content: trimmed,
      };
      db.addMessage(humanMsg);
      io.to(code).emit('new_message', { ...humanMsg, createdAt: Date.now() });
    }

    // Decide if the agent should jump in
    const allMessages = db.getMessages(code);
    const latest = allMessages[allMessages.length - 1];

    if (agent.shouldRespond(room, latest)) {
      io.to(code).emit('agent_typing', true);
      try {
        const reply = await agent.getAgentReply(room, allMessages);
        const agentMsg = {
          id: nanoid(),
          roomCode: code,
          senderType: 'agent',
          senderName: agent.AGENT_NAME,
          content: reply,
        };
        db.addMessage(agentMsg);
        io.to(code).emit('new_message', { ...agentMsg, createdAt: Date.now() });

        // Keep the rolling campaign summary up to date in the background so
        // future turns don't need an ever-growing raw transcript.
        agent.maybeSummarize(room, db.getMessages(code)).catch((err) =>
          console.error('Background summarize failed:', err)
        );
      } catch (err) {
        console.error('Agent error:', err);
        io.to(code).emit('system_message', 'The agent had trouble responding. Try again.');
      } finally {
        io.to(code).emit('agent_typing', false);
      }
    }
  });

  // Let any participant change the AI mode for the room (always / mention / paused)
  socket.on('set_ai_mode', ({ roomCode: code, mode }) => {
    if (!['mention', 'always', 'paused'].includes(mode)) return;
    db.setRoomAiMode(code, mode);
    io.to(code).emit('system_message', `AI response mode set to "${mode}".`);
    io.to(code).emit('ai_mode_update', mode);
  });

  // Live character sheet edits (campaign mode) — broadcast to the room so
  // everyone's party panel stays in sync without needing a page reload.
  socket.on('update_character', ({ roomCode: code, sheet }) => {
    if (!code || !clientId) return;
    const updated = db.upsertCharacter(code, clientId, { ...sheet, player_name: displayName });
    io.to(code).emit('character_update', updated);
  });

  // Button-triggered version of the same pipeline the "/character" chat
  // command runs.
  socket.on('roll_new_character', ({ roomCode: code }) => {
    if (!code || !clientId) return;
    runCharacterCreation(code, clientId, displayName);
  });

  socket.on('disconnect', () => {
    if (currentRoom && displayName) {
      socket.to(currentRoom).emit('system_message', `${displayName} left the chat.`);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Group chat server running on http://localhost:${PORT}`);
});
