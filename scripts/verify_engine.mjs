#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyGameAction,
  calculateActualCost,
  calculateReductionDetail,
  canBraveCombine,
  computeAIAction,
  createInitialGameState,
  getFieldSymbols,
  getUnitBP,
  getUnitKeywords,
  maskGameState,
  validateDeck,
} from '../shared/dist/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

// 1. Load all cards & starter decks
const cardsDir = path.join(root, 'data', 'cards');
const catalog = {};
let totalCards = 0;
for (const file of fs.readdirSync(cardsDir).filter((f) => f.endsWith('.json'))) {
  const arr = JSON.parse(fs.readFileSync(path.join(cardsDir, file), 'utf-8'));
  for (const c of arr) {
    catalog[c.id] = c;
    totalCards += 1;
  }
}
console.log(`Loaded ${totalCards} cards across ${fs.readdirSync(cardsDir).length} sets.`);
assert(totalCards >= 1500, 'Expected at least 1500 official cards');

const starterDecks = JSON.parse(
  fs.readFileSync(path.join(root, 'data', 'starter_decks.json'), 'utf-8')
);
assert.equal(starterDecks.length, 6, 'Expected 6 Zodiac starter decks');
for (const d of starterDecks) {
  const res = validateDeck(d, catalog);
  assert(res.valid, `Starter deck ${d.id} invalid: ${res.errors.join(', ')}`);
  console.log(`  OK Deck: ${d.name} (${res.totalCards} cards)`);
}

// =========================================================================
// 2. COST REDUCTION SYSTEM UNIT TESTS (輕減系統驗證)
// =========================================================================
console.log('\n--- Testing Cost Reduction System ---');

// 2a. Verify Brave symbols (0-sym vs 1-sym) & Double-symbol Spirit
assert.equal(catalog['BS10-061'].symbols, 0, 'BS10-061 (剣鎧竜) must have 0 symbols');
assert.equal(catalog['BS10-062'].symbols, 0, 'BS10-062 (砲凰竜) must have 0 symbols');
assert.equal(catalog['SD03-010'].symbols, 1, 'SD03-010 (砲竜バル・ガンナー) must have 1 symbol');
assert.equal(catalog['BS09-X35'].symbols, 2, 'BS09-X35 (超神星龍) must have 2 symbols');

// 2b. Multi-color single symbol (BS09-001 treated as Red+Blue) must NOT double-count!
const mockMultiPlayer = {
  field: [
    {
      uid: 'u1',
      cardId: 'BS09-001', // Red spirit treated as Blue too, 1 symbol
      owner: 0,
      cores: 1,
      hasSoulCore: false,
      exhausted: false,
      brave: null,
      tempBpTurn: 0,
      tempBpBattle: 0,
      tempSymbolsTurn: 0,
      tempKeywordsTurn: [],
      assaultUsedThisTurn: 0,
      cannotBeBlockedBattle: false,
    },
  ],
  nexuses: [],
};
// SD03-008 has cost 4, reductions ['blue', 'red'] -> 1 dual-color symbol can only reduce by 1!
const dualRedDetail = calculateReductionDetail(catalog['SD03-008'], mockMultiPlayer, catalog);
assert.equal(dualRedDetail.reducedBy, 1, '1 dual-color symbol must only reduce 1 pip, not 2');
assert.equal(dualRedDetail.actualCost, 3);

// 2c. 0-symbol Brave gives 0 reduction; 1-symbol Brave gives +1 reduction
const mockBrave0Player = {
  field: [
    {
      uid: 'u1',
      cardId: 'SD03-006', // 1 red sym
      owner: 0,
      cores: 1,
      hasSoulCore: false,
      exhausted: false,
      brave: { uid: 'b0', cardId: 'BS10-062' }, // 0 sym brave
      tempBpTurn: 0,
      tempBpBattle: 0,
      tempSymbolsTurn: 0,
      tempKeywordsTurn: [],
      assaultUsedThisTurn: 0,
      cannotBeBlockedBattle: false,
    },
  ],
  nexuses: [],
};
assert.equal(getFieldSymbols(mockBrave0Player, catalog).red, 1, '0-symbol Brave must NOT add reduction symbol');
const mockBrave1Player = {
  field: [
    {
      ...mockBrave0Player.field[0],
      brave: { uid: 'b1', cardId: 'SD03-010' }, // 1 red sym brave
    },
  ],
  nexuses: [],
};
assert.equal(getFieldSymbols(mockBrave1Player, catalog).red, 2, '1-symbol Brave must add +1 red symbol');
assert.equal(calculateActualCost(catalog['BS11-002'], mockBrave1Player, catalog), 0, 'Cost 2 with 2 red reductions & 2 red symbols -> 0');

// 2d. Double-symbol Spirit gives 2 symbols by itself
const mockDoubleSym = {
  field: [{ ...mockBrave0Player.field[0], cardId: 'BS09-X35', brave: null }],
  nexuses: [],
};
assert.equal(getFieldSymbols(mockDoubleSym, catalog).red, 2);

// 2e. Summon using Lv1 Spirit's core (previously killed the newly summoned Spirit!)
{
  const st = createInitialGameState(
    {
      matchId: 'test_lv1_core',
      p0: { id: 'p0', name: 'P0', isAI: true, deck: starterDecks[0] },
      p1: { id: 'p1', name: 'P1', isAI: true, deck: starterDecks[1] },
      firstPlayer: 0,
    },
    catalog
  );
  const p0 = st.players[0];
  p0.reserve = 1;
  p0.reserveHasSoulCore = false;
  p0.field = [
    {
      uid: 'donor',
      cardId: 'SD03-001', // 1 Red sym, Lv1 core = 1
      owner: 0,
      cores: 1,
      hasSoulCore: false,
      exhausted: false,
      brave: null,
      tempBpTurn: 0,
      tempBpBattle: 0,
      tempSymbolsTurn: 0,
      tempKeywordsTurn: [],
      assaultUsedThisTurn: 0,
      cannotBeBlockedBattle: false,
    },
  ];
  p0.hand = [{ uid: 'new_sp', cardId: 'BS13-002' }]; // Cost 2, 1 Red red -> actual cost 1, Lv1 = 1
  const res = applyGameAction(
    st,
    0,
    { type: 'SUMMON_SPIRIT', handUid: 'new_sp', initialCores: 1 },
    catalog
  );
  assert.equal(res.ok, true, `Summon using Lv1 field core should succeed: ${res.error}`);
  assert.equal(p0.field.length, 1, 'New Spirit should survive and donor should annihilate');
  assert.equal(p0.field[0].uid, 'new_sp');
  assert.equal(p0.field[0].cores, 1);
  console.log('  OK Cost reduction, multi-color bipartite matching, Brave symbols, & Lv1 donor summon!');
}

// =========================================================================
// 3. CARD EFFECTS AUTOMATION UNIT TESTS (卡牌效果驗證)
// =========================================================================
console.log('\n--- Testing Card Effects Automation ---');

// 3a. SD03-010 Braved Attack draws 1 AND destroys opponent BP<=4000 + BS10-081 Nexus draws 1 on destroy + Lv2 Awaken!
{
  const st = createInitialGameState(
    {
      matchId: 'test_effects_red',
      p0: { id: 'p0', name: 'P0', isAI: true, deck: starterDecks[0] },
      p1: { id: 'p1', name: 'P1', isAI: true, deck: starterDecks[1] },
      firstPlayer: 0,
    },
    catalog
  );
  st.turnNumber = 2;
  st.phase = 'attack';
  const p0 = st.players[0];
  const p1 = st.players[1];
  p0.hand = [];
  p0.nexuses = [
    { uid: 'nx1', cardId: 'BS10-081', owner: 0, cores: 1, hasSoulCore: false, exhausted: false }, // 灼熱の谷 Lv2!
  ];
  p0.field = [
    {
      uid: 'u_atk',
      cardId: 'SD03-006', // 太陽龍 (星竜)
      owner: 0,
      cores: 1,
      hasSoulCore: false,
      exhausted: false,
      brave: { uid: 'b_gunner', cardId: 'SD03-010' }, // 砲竜バル・ガンナー
      tempBpTurn: 0,
      tempBpBattle: 0,
      tempSymbolsTurn: 0,
      tempKeywordsTurn: [],
      assaultUsedThisTurn: 0,
      cannotBeBlockedBattle: false,
    },
    {
      uid: 'u_aura',
      cardId: 'BS11-002', // コメットワイアーム: 自分のアタックステップ 星竜 BP+1000
      owner: 0,
      cores: 1,
      hasSoulCore: false,
      exhausted: false,
      brave: null,
      tempBpTurn: 0,
      tempBpBattle: 0,
      tempSymbolsTurn: 0,
      tempKeywordsTurn: [],
      assaultUsedThisTurn: 0,
      cannotBeBlockedBattle: false,
    },
  ];
  p1.field = [
    {
      uid: 'opp_weak',
      cardId: 'SD03-001', // BP 1000
      owner: 1,
      cores: 1,
      hasSoulCore: false,
      exhausted: false,
      brave: null,
      tempBpTurn: 0,
      tempBpBattle: 0,
      tempSymbolsTurn: 0,
      tempKeywordsTurn: [],
      assaultUsedThisTurn: 0,
      cannotBeBlockedBattle: false,
    },
  ];

  // Check BS11-002 aura (+1000 to 星竜 during own attack step)
  const expectedAtkBp = (catalog['SD03-006'].levels[0].bp ?? 0) + (catalog['SD03-010'].braveBp ?? 0) + 1000;
  assert.equal(
    getUnitBP(p0.field[0], catalog, p0, { activePlayer: 0, phase: 'attack' }),
    expectedAtkBp,
    'BS11-002 attack-step 星竜 BP+1000 aura must apply!'
  );

  // Check BS10-081 Lv2 grants 【覺醒】 to 星竜
  assert(
    getUnitKeywords(p0.field[0], catalog, p0).includes('覺醒'),
    'BS10-081 Lv2 must grant 【覺醒】 to 星竜 Spirit!'
  );

  // Declare attack with Braved SD03-006 + SD03-010
  const atkRes = applyGameAction(st, 0, { type: 'DECLARE_ATTACK', attackerUid: 'u_atk' }, catalog);
  assert.equal(atkRes.ok, true);
  assert.equal(p1.field.length, 0, 'SD03-010 Braved attack must destroy opponent BP<=4000 Spirit!');
  // Drew 1 from SD03-010 + 1 from BS10-081 (when opponent spirit destroyed in attack step) = 2 cards!
  assert.equal(p0.hand.length, 2, `Expected 2 cards drawn (SD03-010 + BS10-081), got ${p0.hand.length}`);
  console.log('  OK SD03-010 Braved draw+destroy, BS11-002 BP aura, & BS10-081 destroy-draw + Lv2 Awaken!');
}

// 3b. BS10-061 vanilla Brave condition & BS09-004 Lv2-gated Clash
{
  const vanillaUnit = {
    uid: 'v1', cardId: 'SD03-001', owner: 0, cores: 1, hasSoulCore: false, exhausted: false,
    brave: null, tempBpTurn: 0, tempBpBattle: 0, tempSymbolsTurn: 0, tempKeywordsTurn: [],
    assaultUsedThisTurn: 0, cannotBeBlockedBattle: false,
  };
  const effectUnit = { ...vanillaUnit, uid: 'e1', cardId: 'BS11-002' };
  assert.equal(canBraveCombine(catalog['BS10-061'], vanillaUnit, catalog).ok, true);
  assert.equal(canBraveCombine(catalog['BS10-061'], effectUnit, catalog).ok, false, 'BS10-061 requires vanilla Spirit');

  const clashLv1 = { ...vanillaUnit, cardId: 'BS09-004', cores: 1 };
  const clashLv2 = { ...vanillaUnit, cardId: 'BS09-004', cores: 3 };
  assert.equal(getUnitKeywords(clashLv1, catalog).includes('激突'), false, 'Lv2-Lv3 Clash must NOT activate at Lv1');
  assert.equal(getUnitKeywords(clashLv2, catalog).includes('激突'), true, 'Lv2-Lv3 Clash MUST activate at Lv2');
  console.log('  OK Vanilla Brave condition & Lv-gated keywords!');
}

// 3c. Purple core removal + BS10-X01 core removal immunity + Nexus destroy (SD03-011)
{
  const st = createInitialGameState(
    {
      matchId: 'test_purple_nexus',
      p0: { id: 'p0', name: 'P0', isAI: true, deck: starterDecks[1] },
      p1: { id: 'p1', name: 'P1', isAI: true, deck: starterDecks[0] },
      firstPlayer: 0,
    },
    catalog
  );
  const p0 = st.players[0];
  const p1 = st.players[1];
  p0.reserve = 10;
  p0.hand = [{ uid: 'brv_nx', cardId: 'SD03-011' }]; // Summon destroys 1 opponent Nexus
  p1.nexuses = [{ uid: 'opp_nx', cardId: 'BS10-081', owner: 1, cores: 0, hasSoulCore: false, exhausted: false }];
  const res = applyGameAction(st, 0, { type: 'SUMMON_SPIRIT', handUid: 'brv_nx', initialCores: 1 }, catalog);
  assert.equal(res.ok, true);
  assert.equal(p1.nexuses.length, 0, 'SD03-011 summon must destroy opponent Nexus!');
  console.log('  OK Nexus destruction on summon!');
}

// =========================================================================
// 4. FULL AI-VS-AI MATCHUPS ACROSS ALL 6 ZODIAC DECKS
// =========================================================================
console.log('\n--- Simulating Full Matches Across All 6 Zodiac Starter Decks ---');
const pairs = [
  [0, 3], // Red vs White
  [1, 2], // Purple vs Green
  [4, 5], // Yellow vs Blue
];
for (const [i, j] of pairs) {
  const st = createInitialGameState(
    {
      matchId: `sim_${i}_${j}`,
      p0: { id: 'p0', name: starterDecks[i].name.split('・')[0], isAI: true, deck: starterDecks[i] },
      p1: { id: 'p1', name: starterDecks[j].name.split('・')[0], isAI: true, deck: starterDecks[j] },
      firstPlayer: 0,
    },
    catalog
  );
  let steps = 0;
  while (st.winner === null && steps < 350) {
    let acted = false;
    for (const idx of [0, 1]) {
      const act = computeAIAction(st, idx, catalog);
      if (act) {
        const r = applyGameAction(st, idx, act, catalog);
        assert(r.ok, `Match ${i}v${j} failed at step ${steps}: ${JSON.stringify(act)} -> ${r.error}`);
        acted = true;
        steps += 1;
        break;
      }
    }
    assert(acted, `Match ${i}v${j} stalled at turn ${st.turnNumber} ${st.phase}/${st.battle.subStep}`);
  }
  const masked = maskGameState(st, 0);
  assert.equal(masked.players[1].hand.length, 0);
  console.log(
    `  OK ${st.players[0].name} vs ${st.players[1].name}: ${steps} actions, ${st.turnNumber} turns -> Winner: ${
      st.winner !== null ? st.players[st.winner].name : 'ongoing'
    }`
  );
}

console.log('\nALL REDUCTION & EFFECT ENGINE VERIFICATION TESTS PASSED!');
