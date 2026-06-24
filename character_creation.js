// character_creation.js
// Runs the complete Nephilim character creation pipeline (Parts 1-4 of the
// ruleset) automatically with real dice, instead of asking a player to type
// individual /roll commands one mechanic at a time. Player-facing narrative
// choices (V.I.B.E. answers, kept-vs-rejected upbringing, trait flavor/look,
// which accepted kingdom to choose on a tie) are left as fields the caller
// can pass in or fill in afterward -- this module handles everything that is
// genuinely a dice result, not a choice.
const { secureRandomInt } = require('./dice');

function rollDie(sides) {
  return secureRandomInt(sides);
}

function rollTwiceTakeHigher(sides) {
  const a = rollDie(sides);
  const b = rollDie(sides);
  return { rolls: [a, b], result: Math.max(a, b) };
}

// ---------------- Reference tables ----------------

const KINGDOM_TABLE = { 1: 'Light', 2: 'Time', 3: 'Spirit', 4: 'Fire', 5: 'Water', 6: 'Rot', 7: 'Terra', 8: 'Insect' };

const TRAIT_TABLE = {
  1: 'Unusual ears', 2: 'Horns', 3: 'Tail', 4: 'Wings', 5: 'Claws',
  6: 'Unusual or multiple eyes', 7: 'Unusual skin', 8: 'Visible elemental',
  9: 'Unusual voice', 10: 'Unusual or extra limbs', 11: 'Player preference', 12: 'None',
};

const SOCIAL_CLASS_TABLE = {
  1: 'Aristocrat', 2: 'Noble', 3: 'Disgraced Noble', 4: 'Territory Boss', 5: 'Regular Citizen', 6: 'No Stable Family Unit',
};

const UPBRINGING_THRESHOLD = {
  Aristocrat: 4, Noble: 3, 'Disgraced Noble': 3, 'Territory Boss': 2, 'Regular Citizen': 3, 'No Stable Family Unit': 4,
};

const SUPEREGO_BY_CLASS = {
  Aristocrat: { pass: 2, fail: 4 },
  Noble: { pass: 3, fail: 5 },
  'Disgraced Noble': { pass: 3, fail: 6 },
  'Territory Boss': { pass: 4, fail: 6 },
  'Regular Citizen': { pass: 5, fail: 7 },
  'No Stable Family Unit': { pass: 6, fail: 9 },
};

const MIND_BASELINE_BY_CLASS = {
  Aristocrat: { IQ: 2, EQ: -1, SQ: 2, AQ: -1 },
  Noble: { IQ: 1, EQ: 0, SQ: 1, AQ: 0 },
  'Disgraced Noble': { IQ: 1, EQ: 1, SQ: -1, AQ: 1 },
  'Territory Boss': { IQ: 0, EQ: 1, SQ: 1, AQ: 1 },
  'Regular Citizen': { IQ: 0, EQ: 0, SQ: 1, AQ: 0 },
  'No Stable Family Unit': { IQ: -1, EQ: 2, SQ: -1, AQ: 2 },
};

const BODY_KINGDOM_MODIFIERS = {
  Terra: [['Durability', 1], ['Dexterity', -1]],
  Fire: [['Strength', 1], ['Speed', -1]],
  Water: [['Dexterity', 1], ['Speed', -1]],
  Insect: [['Dexterity', 1], ['Strength', -1]],
  Rot: [['Durability', 1], ['Dexterity', -1]],
  Spirit: [['Speed', 1], ['Strength', -1]],
  Time: [['Speed', 1], ['Durability', -1]],
  Light: [['Strength', 1], ['Durability', -1]],
};

const REFLEX_KINGDOM_MODIFIERS = {
  Insect: [['Reaction', 1], ['Resonance', -1]],
  Terra: [['Balance', 1], ['Resonance', -1]],
  Rot: [['Resonance', 1], ['Reaction', -1]],
  Water: [['Balance', 1], ['Resonance', 1], ['Reaction', -1]],
  Fire: [['Reaction', 1], ['Balance', -1]],
  Spirit: [['Resonance', 1], ['Balance', -1]],
  Time: [['Reaction', 1], ['Resonance', 1], ['Balance', -1]],
  Light: [['Reaction', 1], ['Resonance', -1]],
};

const ELEMENT_SENSE = { Fire: 'Taste', Spirit: 'Smell', Rot: 'Touch', Terra: 'Sight', Water: 'Hearing' };

const MIND_KINGDOM_MODIFIERS = {
  Insect: { bonus: ['SQ', 'IQ'], penalty: 'EQ' },
  Terra: { bonus: ['AQ'], penalty: null },
  Rot: { bonus: ['SQ', 'EQ'], penalty: 'IQ' },
  Water: { bonus: ['EQ', 'IQ'], penalty: 'SQ' },
  Fire: { bonus: ['EQ'], penalty: null },
  Spirit: { bonus: ['IQ'], penalty: null },
  Time: { bonus: ['SQ', 'AQ'], penalty: 'EQ' },
  Light: { bonus: ['SQ'], penalty: null },
};

const KINGDOM_ID_MODIFIER = { Rot: 4, Time: 4, Fire: 3, Terra: 3, Water: 2, Insect: 2, Light: 1, Spirit: 1 };

const BASE_BMN_BY_DEMON_RATIO = { 1: 10, 2: 8, 3: 6, 4: 4 };

const KINGDOM_NATURAL_ELEMENT = { Terra: 'Terra', Fire: 'Fire', Water: 'Water', Rot: 'Rot', Spirit: 'Spirit', Insect: 'Terra', Time: 'Spirit', Light: 'Fire' };
const COMPATIBLE_ELEMENTS = { Spirit: ['Water', 'Fire'], Terra: ['Fire', 'Rot'], Water: ['Rot', 'Spirit'], Fire: ['Spirit', 'Terra'], Rot: ['Terra', 'Water'] };
const ALL_ELEMENTS = ['Spirit', 'Terra', 'Water', 'Fire', 'Rot'];

function pick(arr) {
  return arr[rollDie(arr.length) - 1];
}

// ---------------- Pipeline steps ----------------

function rollHeritageRatio() {
  const a = rollDie(4);
  const b = rollDie(4);
  return { demon: a, human: b, rolls: [a, b], display: `${a}:${b}` };
}

function rollBirthRealm(demonRatio) {
  if (demonRatio >= 2) {
    return { realm: 'The Undercommons', rollNote: 'No roll required (demon-side ratio 2+)' };
  }
  const coin = rollDie(2);
  const realm = coin === 1 ? 'The Exterium' : 'The Undercommons';
  return { realm, rollNote: `Coin flip: ${coin === 1 ? 'Heads' : 'Tails'}` };
}

function rollKingdomHeritage(demonRatio) {
  const numRolls = Math.max(1, demonRatio);
  const kingdoms = [];
  const rawRolls = [];
  for (let i = 0; i < numRolls; i++) {
    const r = rollDie(8);
    rawRolls.push(r);
    kingdoms.push(KINGDOM_TABLE[r]);
  }
  return { kingdoms, rawRolls };
}

function rollPhysicalTraits(kingdoms) {
  return kingdoms.map((kingdom) => {
    const r = rollDie(12);
    return { kingdom, roll: r, trait: TRAIT_TABLE[r] };
  });
}

function rollSocialClass() {
  const r = rollDie(6);
  return { roll: r, socialClass: SOCIAL_CLASS_TABLE[r] };
}

function rollUpbringingQuality(socialClass) {
  const threshold = UPBRINGING_THRESHOLD[socialClass];
  const roll = rollDie(6);
  const passed = roll >= threshold;
  const superego = SUPEREGO_BY_CLASS[socialClass][passed ? 'pass' : 'fail'];
  return { roll, threshold, passed, superego };
}

function rollKingdomAcceptance(kingdoms, upbringingPassed) {
  if (!upbringingPassed) return { attempted: false, results: [], chosen: null, allPassed: [] };
  const results = kingdoms.map((kingdom) => {
    const roll = rollDie(6);
    return { kingdom, roll, passed: roll >= 4 };
  });
  const passedKingdoms = results.filter((r) => r.passed).map((r) => r.kingdom);
  const chosen = passedKingdoms.length > 0 ? passedKingdoms[0] : null;
  return { attempted: true, results, chosen, allPassed: passedKingdoms };
}

function rollPowerManifestation(demonRatio, realm) {
  const baseBMN = BASE_BMN_BY_DEMON_RATIO[demonRatio] ?? 10;
  const realmModifier = realm === 'The Undercommons' ? -2 : 2;
  const modifiedBMN = Math.max(0, baseBMN + realmModifier);
  const roll = rollDie(12);
  const manifested = roll >= modifiedBMN;
  return { baseBMN, realmModifier, modifiedBMN, roll, manifested };
}

function rollElement(primaryKingdom) {
  const roll = rollDie(12);
  let element;
  let note = null;
  if (roll <= 3) {
    element = 'Null';
    note = 'No elemental attunement -- ability expression is purely physical';
  } else if (roll === 4) {
    element = 'Spirit';
  } else if (roll === 5) {
    element = 'Terra';
  } else if (roll === 6) {
    element = 'Water';
  } else if (roll === 7) {
    element = 'Fire';
  } else if (roll === 8) {
    element = 'Rot';
  } else if (roll === 9) {
    const compatible = COMPATIBLE_ELEMENTS[KINGDOM_NATURAL_ELEMENT[primaryKingdom]] || ALL_ELEMENTS;
    element = pick(compatible);
    note = `One of ${primaryKingdom}'s compatible elements`;
  } else if (roll === 10) {
    const natural = KINGDOM_NATURAL_ELEMENT[primaryKingdom];
    const compatible = COMPATIBLE_ELEMENTS[natural] || [];
    const unexpected = ALL_ELEMENTS.filter((e) => e !== natural && !compatible.includes(e));
    element = unexpected.length ? pick(unexpected) : pick(ALL_ELEMENTS);
    note = 'A conflicting or unexpected element';
  } else {
    element = KINGDOM_NATURAL_ELEMENT[primaryKingdom] || pick(ALL_ELEMENTS);
    note = `${primaryKingdom}'s origin-kingdom element`;
  }
  return { roll, element, note, senseElevated: ELEMENT_SENSE[element] || null };
}

function rollBodyStat(kingdoms, traits) {
  const { rolls, result } = rollTwiceTakeHigher(8);
  const sub = { Durability: 1, Strength: 1, Endurance: 1, Speed: 1, Dexterity: 1 };
  const pointsToDistribute = Math.max(0, result - 5);

  kingdoms.forEach((kingdom) => {
    (BODY_KINGDOM_MODIFIERS[kingdom] || []).forEach(([key, amt]) => {
      sub[key] += amt;
    });
  });

  const traitBodyBonus = { Wings: ['Speed', 1], Tail: ['Dexterity', 1], Claws: ['Strength', 1], Horns: ['Strength', 1], 'Unusual or extra limbs': ['Strength', 1], 'Unusual skin': ['Durability', 1] };
  traits.forEach(({ trait }) => {
    const bonus = traitBodyBonus[trait];
    if (bonus) sub[bonus[0]] += bonus[1];
  });

  const keys = Object.keys(sub);
  let remaining = pointsToDistribute;
  let i = 0;
  while (remaining > 0) {
    sub[keys[i % keys.length]] += 1;
    remaining -= 1;
    i += 1;
  }

  // Each sub-component has a stated minimum of 1 per the rules. Multiple
  // overlapping kingdom penalties can otherwise push one below that floor --
  // enforce it as a hard clamp after all modifiers and allocation are applied.
  keys.forEach((k) => { sub[k] = Math.max(1, sub[k]); });

  return { rolls, result, pointsToDistribute, subComponents: sub, maxHealth: Math.max(5, sub.Durability * 5) };
}

function rollReflexStat(kingdoms, traits, elementResult) {
  const { rolls, result } = rollTwiceTakeHigher(6);
  const sub = { Perception: 0, Balance: 0, Reaction: 0, Resonance: 0 };

  const appliedKingdoms = new Set();
  kingdoms.forEach((kingdom) => {
    if (appliedKingdoms.has(kingdom)) return;
    appliedKingdoms.add(kingdom);
    (REFLEX_KINGDOM_MODIFIERS[kingdom] || []).forEach(([key, amt]) => {
      sub[key] += amt;
    });
  });

  const traitReflexBonus = { 'Unusual ears': 'Perception', 'Unusual or multiple eyes': 'Perception', Wings: 'Perception', Tail: 'Balance', 'Unusual or extra limbs': 'Balance', Claws: 'Reaction', 'Unusual voice': 'Reaction', Horns: 'Resonance', 'Unusual skin': 'Resonance', 'Visible elemental': 'Resonance' };
  traits.forEach(({ trait }) => {
    const key = traitReflexBonus[trait];
    if (key) sub[key] += 1;
  });

  if (elementResult && elementResult.senseElevated) {
    sub.Perception += 1;
  }

  return { rolls, result, subComponents: sub };
}

function rollSoulStat(powerManifestation) {
  if (!powerManifestation.manifested) {
    return { active: false, rolls: null, result: null, note: 'Dormant -- exists as a stat but produces no active expression until a future Stress Manifestation roll succeeds during play.' };
  }
  const { rolls, result } = rollTwiceTakeHigher(10);
  return { active: true, rolls, result };
}

function rollMindStat(socialClass, kingdoms, acceptance) {
  const roll = rollDie(10);
  const sub = { IQ: 0, EQ: 0, SQ: 0, AQ: 0 };

  const baseline = MIND_BASELINE_BY_CLASS[socialClass];
  Object.keys(baseline).forEach((k) => { sub[k] += baseline[k]; });

  const appliedAffinity = new Set();
  kingdoms.forEach((kingdom) => {
    if (appliedAffinity.has(kingdom)) return;
    appliedAffinity.add(kingdom);
    const mod = MIND_KINGDOM_MODIFIERS[kingdom];
    if (!mod) return;
    mod.bonus.forEach((k) => { sub[k] += 1; });
    if (mod.penalty) sub[mod.penalty] -= 1;
  });

  const acceptanceBonusMap = {
    Insect: ['IQ', 'SQ'], Terra: ['AQ'], Rot: ['SQ', 'EQ'], Water: ['EQ', 'IQ'],
    Fire: ['EQ'], Light: ['SQ'], Spirit: ['IQ'], Time: ['SQ', 'AQ'],
  };
  if (acceptance.chosen) {
    (acceptanceBonusMap[acceptance.chosen] || []).forEach((k) => { sub[k] += 1; });
  }

  return { roll, subComponents: sub };
}

function rollEgoStat(demonRatio, kingdoms, upbringing, mindAQ) {
  const roll = rollDie(12);
  const idRoll = rollDie(6);

  const validKingdomMods = kingdoms.map((k) => KINGDOM_ID_MODIFIER[k]).filter((v) => v !== undefined);
  const avgKingdomIdMod = validKingdomMods.length
    ? Math.ceil(validKingdomMods.reduce((a, b) => a + b, 0) / validKingdomMods.length)
    : 0;

  const id = idRoll + demonRatio + avgKingdomIdMod;
  const superego = upbringing.superego;
  const discipline = Math.max(0, mindAQ);

  return { roll, id, idRoll, kingdomIdModifier: avgKingdomIdMod, superego, discipline };
}

// ---------------- Full pipeline ----------------

function createCharacter() {
  const heritageRatio = rollHeritageRatio();
  const birthRealm = rollBirthRealm(heritageRatio.demon);
  const kingdomHeritage = rollKingdomHeritage(heritageRatio.demon);
  const physicalTraits = rollPhysicalTraits(kingdomHeritage.kingdoms);
  const socialClassResult = rollSocialClass();
  const upbringing = rollUpbringingQuality(socialClassResult.socialClass);
  const acceptance = rollKingdomAcceptance(kingdomHeritage.kingdoms, upbringing.passed);
  const powerManifestation = rollPowerManifestation(heritageRatio.demon, birthRealm.realm);
  const primaryKingdom = kingdomHeritage.kingdoms[0];
  const element = powerManifestation.manifested ? rollElement(primaryKingdom) : null;

  const body = rollBodyStat(kingdomHeritage.kingdoms, physicalTraits);
  const reflex = rollReflexStat(kingdomHeritage.kingdoms, physicalTraits, element);
  const soul = rollSoulStat(powerManifestation);
  const mind = rollMindStat(socialClassResult.socialClass, kingdomHeritage.kingdoms, acceptance);
  const ego = rollEgoStat(heritageRatio.demon, kingdomHeritage.kingdoms, upbringing, mind.subComponents.AQ);

  return {
    heritageRatio,
    birthRealm,
    kingdomHeritage,
    physicalTraits,
    socialClass: socialClassResult,
    upbringing,
    acceptance,
    powerManifestation,
    element,
    stats: { body, reflex, soul, mind, ego },
  };
}

function formatCreationSummary(result) {
  const lines = [];
  lines.push(`Heritage Ratio: ${result.heritageRatio.display} (demon:human) [rolled 2D4: ${result.heritageRatio.rolls.join(', ')}]`);
  lines.push(`Birth Realm: ${result.birthRealm.realm} (${result.birthRealm.rollNote})`);
  lines.push(`Kingdom Heritage: ${result.kingdomHeritage.kingdoms.join(', ')} [D8 rolls: ${result.kingdomHeritage.rawRolls.join(', ')}]`);

  const traitLines = result.physicalTraits.map((t) => `${t.kingdom} -> ${t.trait} (rolled ${t.roll})`).join('; ');
  lines.push(`Physical Traits: ${traitLines}`);

  lines.push(`Social Class: ${result.socialClass.socialClass} (rolled ${result.socialClass.roll})`);
  lines.push(`Upbringing Quality: ${result.upbringing.passed ? 'Pass' : 'Fail'} (rolled ${result.upbringing.roll} vs threshold ${result.upbringing.threshold}) -> Superego ${result.upbringing.superego}`);

  if (result.acceptance.attempted) {
    const accSummary = result.acceptance.results.map((r) => `${r.kingdom}: ${r.roll}${r.passed ? ' (passed)' : ''}`).join(', ');
    lines.push(`Kingdom Acceptance: ${accSummary} -> Chosen: ${result.acceptance.chosen || 'none passed'}`);
  } else {
    lines.push('Kingdom Acceptance: not attempted (Upbringing Quality failed)');
  }

  lines.push(`Power Manifestation: ${result.powerManifestation.manifested ? 'MANIFESTED' : 'DORMANT'} (BMN ${result.powerManifestation.modifiedBMN}, rolled ${result.powerManifestation.roll})`);

  if (result.element) {
    lines.push(`Element: ${result.element.element}${result.element.note ? ` (${result.element.note})` : ''} [rolled ${result.element.roll}]${result.element.senseElevated ? `, Perception elevated: ${result.element.senseElevated}` : ''}`);
  }

  const b = result.stats.body;
  lines.push(`Body: ${b.result} (rolled ${b.rolls.join('/')}, took higher) -> ${JSON.stringify(b.subComponents)}, Max Health ${b.maxHealth}`);

  const r = result.stats.reflex;
  lines.push(`Reflex: ${r.result} (rolled ${r.rolls.join('/')}, took higher) -> ${JSON.stringify(r.subComponents)}`);

  const s = result.stats.soul;
  lines.push(s.active ? `Soul: ${s.result} (rolled ${s.rolls.join('/')}, took higher) -- ACTIVE` : 'Soul: DORMANT (no active expression yet)');

  const m = result.stats.mind;
  lines.push(`Mind: ${m.roll} (single roll) -> ${JSON.stringify(m.subComponents)}`);

  const e = result.stats.ego;
  lines.push(`Ego: ${e.roll} (single roll) -> Id ${e.id}, Superego ${e.superego}, Discipline ${e.discipline}`);

  return lines.join('\n');
}

module.exports = { createCharacter, formatCreationSummary };
