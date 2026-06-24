// dice.js
// Parses and rolls standard tabletop dice notation, e.g. "1d8", "2d10kh1".
// Uses Node's crypto for randomness rather than Math.random, since this feeds
// into a game outcome players should trust isn't subtly biased or predictable.
const crypto = require('crypto');

function secureRandomInt(max) {
  // Returns an integer in [1, max], inclusive, uniformly distributed.
  return crypto.randomInt(1, max + 1);
}

// Nephilim's five core stats each use a specific die, and four of the five
// roll twice and keep the higher result (only Mind and Ego are single rolls).
// This lets a player type "/roll body" instead of remembering "2d8kh1".
const STAT_SHORTCUTS = {
  body: '2d8kh1',
  reflex: '2d6kh1',
  soul: '2d10kh1',
  mind: '1d10',
  ego: '1d12',
};

// Supports: NdM, NdM+K, NdM-K, NdMkhX (keep highest X), NdMklX (keep lowest X)
const DICE_PATTERN = /^(\d+)d(\d+)(k[hl]\d+)?([+-]\d+)?$/i;

function rollDice(notation) {
  let clean = notation.trim().toLowerCase().replace(/\s+/g, '');

  // Allow an optional modifier after a stat name, e.g. "body+2" or "ego -1".
  const statMatch = clean.match(/^(body|reflex|soul|mind|ego)([+-]\d+)?$/);
  if (statMatch) {
    const [, statName, modSuffix] = statMatch;
    clean = STAT_SHORTCUTS[statName] + (modSuffix || '');
  }

  const match = clean.match(DICE_PATTERN);
  if (!match) {
    return {
      error: `Couldn't parse "${notation}". Try a stat name like "body", "reflex", "soul", "mind", "ego" (optionally with a modifier like "body+2"), or raw notation like "1d8" or "2d10kh1".`,
    };
  }

  const [, countStr, sidesStr, keepStr, modStr] = match;
  const count = parseInt(countStr, 10);
  const sides = parseInt(sidesStr, 10);
  const modifier = modStr ? parseInt(modStr, 10) : 0;

  if (count < 1 || count > 100 || sides < 2 || sides > 1000) {
    return { error: 'Dice count must be 1-100 and sides 2-1000.' };
  }

  const rolls = Array.from({ length: count }, () => secureRandomInt(sides));
  let kept = rolls;
  let keepNote = '';

  if (keepStr) {
    const keepHigh = keepStr[1] === 'h';
    const keepCount = parseInt(keepStr.slice(2), 10);
    const sorted = [...rolls].sort((a, b) => (keepHigh ? b - a : a - b));
    kept = sorted.slice(0, keepCount);
    keepNote = ` (kept ${keepHigh ? 'highest' : 'lowest'} ${keepCount})`;
  }

  const subtotal = kept.reduce((a, b) => a + b, 0);
  const total = subtotal + modifier;

  return {
    notation: clean,
    rolls,
    kept,
    modifier,
    total,
    detail: `[${rolls.join(', ')}]${keepNote}${modifier ? (modifier > 0 ? ` +${modifier}` : ` ${modifier}`) : ''} = ${total}`,
  };
}

module.exports = { rollDice, secureRandomInt };
