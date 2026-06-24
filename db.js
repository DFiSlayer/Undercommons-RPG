// db.js
// Simple, dependency-free JSON-file persistence layer for rooms, participants,
// and messages. No native compilation required, so it runs anywhere Node runs.
// For heavier production use, swap this out for a real database (Postgres,
// SQLite via better-sqlite3, etc.) — the function signatures below would stay
// the same, so server.js and agent.js wouldn't need to change.
const fs = require('fs');
const path = require('path');

const DATA_FILE = path.join(__dirname, 'data.json');

function loadData() {
  if (!fs.existsSync(DATA_FILE)) {
    return { rooms: {}, messages: {}, participants: {}, campaigns: {}, characters: {} };
  }
  try {
    const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    // Backfill new fields for data files created before campaign mode existed.
    if (!data.campaigns) data.campaigns = {};
    if (!data.characters) data.characters = {};
    return data;
  } catch {
    return { rooms: {}, messages: {}, participants: {}, campaigns: {}, characters: {} };
  }
}

function saveData(data) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

let cache = loadData();

function createRoom({ code, name, systemPrompt, mode }) {
  cache.rooms[code] = {
    code,
    name,
    system_prompt: systemPrompt || '',
    ai_mode: 'mention',
    room_mode: mode === 'campaign' ? 'campaign' : 'chat',
    created_at: Date.now(),
  };
  cache.messages[code] = [];
  cache.participants[code] = {};
  if (mode === 'campaign') {
    cache.campaigns[code] = {
      setting: systemPrompt || '',
      summary: '',         // running summary of what's happened so far
      npcs: [],             // [{ name, description, status }]
      plot_threads: [],     // [{ title, status }]
      locations: [],        // [{ name, description }]
      turn_order: [],        // array of clientIds, for initiative/turn tracking
      current_turn_index: 0,
      turn_mode: 'free',     // 'free' (anyone acts anytime) | 'strict' (enforced turn order)
    };
  }
  saveData(cache);
}

function getRoom(code) {
  return cache.rooms[code] || null;
}

function setRoomAiMode(code, mode) {
  if (!cache.rooms[code]) return;
  cache.rooms[code].ai_mode = mode;
  saveData(cache);
}

function addMessage({ id, roomCode, senderType, senderName, content }) {
  if (!cache.messages[roomCode]) cache.messages[roomCode] = [];
  cache.messages[roomCode].push({
    id,
    room_code: roomCode,
    sender_type: senderType,
    sender_name: senderName,
    content,
    created_at: Date.now(),
  });
  saveData(cache);
}

function getMessages(roomCode, limit = 200) {
  const all = cache.messages[roomCode] || [];
  return all.slice(-limit);
}

function upsertParticipant({ clientId, roomCode, displayName }) {
  if (!cache.participants[roomCode]) cache.participants[roomCode] = {};
  cache.participants[roomCode][clientId] = {
    client_id: clientId,
    room_code: roomCode,
    display_name: displayName,
    last_seen: Date.now(),
  };
  saveData(cache);
}

function getParticipants(roomCode) {
  const map = cache.participants[roomCode] || {};
  return Object.values(map).sort((a, b) => b.last_seen - a.last_seen);
}

// ---- Campaign state ----

function getCampaign(roomCode) {
  return cache.campaigns[roomCode] || null;
}

function updateCampaign(roomCode, updates) {
  if (!cache.campaigns[roomCode]) return;
  cache.campaigns[roomCode] = { ...cache.campaigns[roomCode], ...updates };
  saveData(cache);
}

// ---- Character sheets ----
// Stored per (roomCode, clientId) so each player owns exactly one sheet per room.

function getCharacter(roomCode, clientId) {
  return (cache.characters[roomCode] || {})[clientId] || null;
}

function getAllCharacters(roomCode) {
  return Object.values(cache.characters[roomCode] || {});
}

function upsertCharacter(roomCode, clientId, sheet) {
  if (!cache.characters[roomCode]) cache.characters[roomCode] = {};
  const existing = cache.characters[roomCode][clientId] || {};
  cache.characters[roomCode][clientId] = { ...existing, ...sheet, client_id: clientId };
  saveData(cache);
  return cache.characters[roomCode][clientId];
}

module.exports = {
  createRoom,
  getRoom,
  setRoomAiMode,
  addMessage,
  getMessages,
  upsertParticipant,
  getParticipants,
  getCampaign,
  updateCampaign,
  getCharacter,
  getAllCharacters,
  upsertCharacter,
};
