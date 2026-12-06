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
  getAttachedBraves,
  getFieldSymbols,
  getUnitBP,
  getUnitCost,
  getUnitKeywords,
  getUnitSymbols,
  maskGameState,
  unitCannotBlock,
  validateDeck,
} from '../shared/dist/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

/**
 * Invariant helper: every player must ALWAYS have strictly 1 Soul Core across all zones,
 * and no empty core pool may ever hold `hasSoulCore === true`.
 */
function assertSoulCoreInvariant(state, contextLabel = '') {
  for (const pIdx of [0, 1]) {
    const p = state.players[pIdx];
    let count = 0;
    if (p.lifeHasSoulCore) {
      assert(p.life > 0, `[${contextLabel}] P${pIdx} lifeHasSoulCore=true with life=0`);
      count += 1;
    }
    if (p.reserveHasSoulCore) {
      assert(p.reserve > 0, `[${contextLabel}] P${pIdx} reserveHasSoulCore=true with reserve=0`);
      count += 1;
    }
    if (p.trashHasSoulCore) {
      assert(p.trashCores > 0, `[${contextLabel}] P${pIdx} trashHasSoulCore=true with trashCores=0`);
      count += 1;
    }
    for (const u of p.field) {
      if (u.hasSoulCore) {
        assert(u.cores > 0, `[${contextLabel}] P${pIdx} unit ${u.uid} hasSoulCore=true with cores=0`);
        count += 1;
      }
    }
    for (const n of p.nexuses) {
      if (n.hasSoulCore) {
        assert(n.cores > 0, `[${contextLabel}] P${pIdx} nexus ${n.uid} hasSoulCore=true with cores=0`);
        count += 1;
      }
    }
    assert.equal(
      count,
      1,
      `[${contextLabel}] Soul Core invariant violated for P${pIdx}: expected 1 Soul Core, found ${count}`
    );
  }
}

function makeReadyMainState(deck0, deck1, catalog, firstPlayer = 0) {
  const st = createInitialGameState(
    {
      matchId: `t_${Date.now()}_${Math.random()}`,
      p0: { id: 'p0', name: 'P0', isAI: false, deck: deck0 },
      p1: { id: 'p1', name: 'P1', isAI: false, deck: deck1 },
      firstPlayer,
    },
    catalog
  );
  const secondPlayer = firstPlayer === 0 ? 1 : 0;
  assert.equal(applyGameAction(st, firstPlayer, { type: 'MULLIGAN', keep: true }, catalog).ok, true);
  assert.equal(applyGameAction(st, secondPlayer, { type: 'MULLIGAN', keep: true }, catalog).ok, true);
  assertSoulCoreInvariant(st, 'after_mulligan');
  return st;
}

function mkUnit(uid, cardId, owner = 0, cores = 1, extra = {}) {
  return {
    uid,
    cardId,
    owner,
    cores,
    hasSoulCore: false,
    exhausted: false,
    brave: null,
    braves: [],
    tempBpTurn: 0,
    tempBpBattle: 0,
    tempSymbolsTurn: 0,
    tempKeywordsTurn: [],
    assaultUsedThisTurn: 0,
    cannotBeBlockedBattle: false,
    ...extra,
  };
}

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
// 2. OFFICIAL GAME RULES AUDIT TESTS (Eternal Ver. 17.0)
// =========================================================================
console.log('\n--- Testing Official Game Rules (Eternal Ver. 17.0) ---');

// 2a. Mulligan Order (P.10 Step 7) + Turn 1 Skip Core & Attack (P.21) + Deck-Out Timing (P.6)
{
  const st = createInitialGameState(
    {
      matchId: 'test_mulligan_turn1',
      p0: { id: 'p0', name: 'P0', isAI: false, deck: starterDecks[0] },
      p1: { id: 'p1', name: 'P1', isAI: false, deck: starterDecks[1] },
      firstPlayer: 0,
    },
    catalog
  );
  // Second player tries to mulligan before First player -> MUST fail!
  const earlyP1 = applyGameAction(st, 1, { type: 'MULLIGAN', keep: true }, catalog);
  assert.equal(earlyP1.ok, false, 'Second player must NOT mulligan before First player');
  assert.equal(applyGameAction(st, 0, { type: 'MULLIGAN', keep: false }, catalog).ok, true);
  assert.equal(st.players[0].hand.length, 4, 'Mulligan redraw must draw 4 cards');
  assert.equal(applyGameAction(st, 1, { type: 'MULLIGAN', keep: true }, catalog).ok, true);

  // Turn 1: Core Step skipped (reserve stays 4), Draw Step executed (hand becomes 5!)
  assert.equal(st.turnNumber, 1);
  assert.equal(st.phase, 'main');
  assert.equal(st.players[0].reserve, 4, 'Turn 1 must skip Core Step (reserve remains 4)');
  assert.equal(st.players[0].hand.length, 5, 'Turn 1 MUST execute Draw Step (4 + 1 = 5 cards)');

  // Empty P1's deck down to 1 card: drawing it on Turn 2 must NOT lose; P1 only loses on P1's NEXT Start Step (Turn 4)!
  st.players[1].deck = [st.players[1].deck[0]];
  assert.equal(applyGameAction(st, 0, { type: 'NEXT_PHASE' }, catalog).ok, true); // Turn 1 skips Attack Step -> Turn 2 begins!
  assert.equal(st.turnNumber, 2);
  assert.equal(st.activePlayer, 1);
  assert.equal(st.players[1].reserve, 5, 'Turn 2 must gain +1 core in Core Step');
  assert.equal(st.players[1].deck.length, 0, 'P1 drew last card in Draw Step');
  assert.equal(st.winner, null, 'Drawing last card must NOT lose immediately (P.6: only at Start Step!)');

  // Advance P1 Turn 2 -> P0 Turn 3 -> P1 Turn 4 Start Step (deck === 0 -> P0 wins!)
  applyGameAction(st, 1, { type: 'NEXT_PHASE' }, catalog); // main -> attack
  applyGameAction(st, 1, { type: 'END_ATTACK_STEP' }, catalog); // end Turn 2 -> Turn 3 (P0)
  applyGameAction(st, 0, { type: 'NEXT_PHASE' }, catalog);
  applyGameAction(st, 0, { type: 'END_ATTACK_STEP' }, catalog); // end Turn 3 -> Turn 4 (P1 Start Step with 0 deck!)
  assert.equal(st.winner, 0, 'Player with 0 deck at Start Step must lose!');
  assertSoulCoreInvariant(st, 'deck_out_end');
  console.log('  OK Mulligan order, Turn 1 skip Core/Attack (with Draw!), & Start-Step deck-out rule!');
}

// 2b. Cost Reduction, Lv1 Donor Summon, & Direct Brave Target Lv1 Protection
{
  const mockMultiPlayer = { field: [mkUnit('u1', 'BS09-001', 0, 1)], nexuses: [] };
  const dualRedDetail = calculateReductionDetail(catalog['SD03-008'], mockMultiPlayer, catalog);
  assert.equal(dualRedDetail.reducedBy, 1, '1 dual-color symbol must only reduce 1 pip');

  const st = makeReadyMainState(starterDecks[0], starterDecks[1], catalog, 0);
  const p0 = st.players[0];
  p0.reserve = 1;
  p0.reserveHasSoulCore = true;
  p0.field = [mkUnit('donor', 'SD03-001', 0, 1)];
  p0.hand = [{ uid: 'new_sp', cardId: 'BS13-002' }]; // Cost 2 - 1 Red = 1, Lv1 = 1
  const res = applyGameAction(st, 0, { type: 'SUMMON_SPIRIT', handUid: 'new_sp', initialCores: 1 }, catalog);
  assert.equal(res.ok, true, res.error);
  assert.equal(p0.field.length, 1);
  assert.equal(p0.field[0].uid, 'new_sp');
  assertSoulCoreInvariant(st, 'lv1_donor_summon');

  // Direct Brave onto a 1-core target Spirit when Reserve doesn't cover full cost -> MUST reject instead of killing target!
  p0.reserve = 0;
  p0.reserveHasSoulCore = false;
  p0.trashCores = 0;
  p0.trashHasSoulCore = false;
  p0.field = [mkUnit('target_sp', 'SD03-006', 0, 1, { hasSoulCore: true })]; // Cost 6, 1 core, 1 red symbol
  p0.hand = [{ uid: 'brv_hand', cardId: 'SD03-010' }]; // Cost 4 - 1 red = 3 actual cost
  const badDirect = applyGameAction(
    st,
    0,
    { type: 'SUMMON_SPIRIT', handUid: 'brv_hand', initialCores: 0, targetUnitUid: 'target_sp' },
    catalog
  );
  assert.equal(badDirect.ok, false, 'Direct Brave must NOT drain target Spirit below Lv1');
  assert.equal(p0.field[0].cores, 1);
  assertSoulCoreInvariant(st, 'direct_brave_lv1_guard');
  console.log('  OK Cost reduction, Lv1 donor summon, & Direct Brave Lv1 target protection!');
}

// 2c. BS10-X01 Core Removal Immunity ("お互い、このスピリット上に置いてあるコアは取り除くことはできない")
{
  const st = makeReadyMainState(starterDecks[0], starterDecks[1], catalog, 0);
  const p0 = st.players[0];
  p0.reserve = 0;
  p0.reserveHasSoulCore = false;
  p0.field = [
    mkUnit('gaia', 'BS10-X01', 0, 4, { hasSoulCore: true }),
    mkUnit('ally', 'BS13-002', 0, 1),
  ];

  // Owner cannot MOVE_CORE off BS10-X01
  const mv = applyGameAction(
    st,
    0,
    { type: 'MOVE_CORE', from: { zone: 'unit', uid: 'gaia' }, to: { zone: 'reserve' }, amount: 1 },
    catalog
  );
  assert.equal(mv.ok, false, 'Owner must NOT be able to move cores off BS10-X01');

  // Owner cannot use BS10-X01's 4 cores to pay summon cost!
  p0.hand = [{ uid: 'sp_cost', cardId: 'SD03-006' }]; // Cost 6 - 2 red = 4 actual cost + 1 Lv1 = 5
  const sumFail = applyGameAction(st, 0, { type: 'SUMMON_SPIRIT', handUid: 'sp_cost', initialCores: 1 }, catalog);
  assert.equal(sumFail.ok, false, 'payCost must NOT take cores from BS10-X01');
  assert.equal(p0.field[0].cores, 4);

  // Opponent Purple core-removal magic cannot remove cores from BS10-X01 either!
  st.turnNumber = 2;
  st.phase = 'attack';
  st.battle.subStep = 'flash1';
  st.battle.flashTurn = 1;
  st.players[1].reserve = 6;
  st.players[1].hand = [{ uid: 'core_theft', cardId: 'BS10-102' }]; // コアスティール: 1個だけになるようにリザーブに置く
  const magRes = applyGameAction(
    st,
    1,
    { type: 'PLAY_MAGIC', handUid: 'core_theft', timing: 'flash', targetUid: 'gaia', targetOwner: 0 },
    catalog
  );
  assert.equal(magRes.ok, true);
  assert.equal(p0.field[0].cores, 4, 'Opponent effect must NOT remove cores from BS10-X01');
  assertSoulCoreInvariant(st, 'bs10_x01_immunity');
  console.log('  OK BS10-X01 mutual core-removal immunity (owner move, cost payment, & opponent magic)!');
}

// 2d. Brave Leave-Field Battle Continuation (P.38) & Simultaneous Tie Queue
{
  const st = makeReadyMainState(starterDecks[0], starterDecks[1], catalog, 0);
  st.turnNumber = 2;
  st.phase = 'attack';
  const p0 = st.players[0];
  const p1 = st.players[1];
  p0.reserve = 3;
  p1.reserve = 5;

  const brv = { uid: 'b_atk', cardId: 'SD03-010' };
  p0.field = [mkUnit('atk_braved', 'SD03-006', 0, 1, { brave: brv, braves: [brv] })];
  p1.hand = [{ uid: 'kill_magic', cardId: 'BS12-084' }];

  // P0 attacks -> enters flash1 (P1 priority)
  assert.equal(applyGameAction(st, 0, { type: 'DECLARE_ATTACK', attackerUid: 'atk_braved' }, catalog).ok, true);
  assert.equal(st.battle.subStep, 'flash1');

  // P1 destroys P0's Braved attacker during Flash 1!
  assert.equal(
    applyGameAction(st, 1, { type: 'PLAY_MAGIC', handUid: 'kill_magic', timing: 'flash' }, catalog).ok,
    true
  );
  assert.equal(st.battle.subStep, 'brave_leave_choice', 'Must prompt human owner to keep Brave');

  // P0 keeps Brave on field -> Brave MUST take over attackerUid AND resume flash1 (NOT end battle!)
  assert.equal(
    applyGameAction(st, 0, { type: 'RESOLVE_BRAVE_LEAVE', keepOnField: true, coresFromReserve: 1 }, catalog).ok,
    true
  );
  assert.equal(st.battle.subStep, 'flash1', 'Battle MUST continue in flash1 after Brave stays on field (P.38)!');
  assert.equal(st.battle.attackerUid, 'b_atk', 'Spirit-mode Brave must become the active attacker!');

  // Both pass Flash 1 -> P1 chooses not to block -> Spirit-mode Brave deals 1 symbol life damage!
  const lifeBefore = p1.life;
  assert.equal(applyGameAction(st, 0, { type: 'FLASH_PASS' }, catalog).ok, true);
  assert.equal(applyGameAction(st, 1, { type: 'FLASH_PASS' }, catalog).ok, true);
  assert.equal(st.battle.subStep, 'block');
  assert.equal(applyGameAction(st, 1, { type: 'DECLARE_BLOCK', blockerUid: null }, catalog).ok, true);
  assert.equal(p1.life, lifeBefore - 1, 'Continuing Brave attacker must deal its 1 symbol damage!');
  assertSoulCoreInvariant(st, 'brave_battle_continuation');

  // Now test simultaneous BP tie between TWO human Braved Spirits -> pendingBraveLeaves queue of 2!
  const b0 = { uid: 'tie_b0', cardId: 'SD03-010' }; // +3000 -> SD03-006 Lv1 (4000+3000=7000)
  const b1 = { uid: 'tie_b1', cardId: 'SD03-010' };
  p0.field = [mkUnit('tie_u0', 'SD03-006', 0, 1, { brave: b0, braves: [b0] })];
  p1.field = [mkUnit('tie_u1', 'SD03-006', 1, 1, { brave: b1, braves: [b1] })];
  p0.reserve = 3;
  p1.reserve = 3;

  applyGameAction(st, 0, { type: 'DECLARE_ATTACK', attackerUid: 'tie_u0' }, catalog);
  applyGameAction(st, 1, { type: 'FLASH_PASS' }, catalog);
  applyGameAction(st, 0, { type: 'FLASH_PASS' }, catalog);
  applyGameAction(st, 1, { type: 'DECLARE_BLOCK', blockerUid: 'tie_u1' }, catalog);
  applyGameAction(st, 1, { type: 'FLASH_PASS' }, catalog);
  applyGameAction(st, 0, { type: 'FLASH_PASS' }, catalog); // BP 7000 vs 7000 tie!

  assert.equal(st.battle.subStep, 'brave_leave_choice');
  assert.equal(st.battle.pendingBraveLeaves.length, 2, 'Both players Braves must be queued on BP tie!');
  assert.equal(
    applyGameAction(st, 0, { type: 'RESOLVE_BRAVE_LEAVE', keepOnField: true, coresFromReserve: 1 }, catalog).ok,
    true
  );
  assert.equal(st.battle.subStep, 'brave_leave_choice', 'Second queued Brave choice must follow immediately');
  assert.equal(
    applyGameAction(st, 1, { type: 'RESOLVE_BRAVE_LEAVE', keepOnField: true, coresFromReserve: 1 }, catalog).ok,
    true
  );
  assert.equal(st.battle.subStep, 'idle', 'Battle finishes cleanly after queue drains');
  assert.equal(p0.field[0].uid, 'tie_b0');
  assert.equal(p1.field[0].uid, 'tie_b1');
  assertSoulCoreInvariant(st, 'brave_tie_queue');
  console.log('  OK Brave leave-field battle continuation (P.38) & simultaneous BP-tie queue!');
}

// =========================================================================
// 3. CARD-SPECIFIC RULES & ZODIAC MECHANICS AUDIT TESTS
// =========================================================================
console.log('\n--- Testing Card-Specific Rules (BS01-BS13 & Zodiac X-Rares) ---');

// 3a. Zodiac System Brave Conditions ("神星/光導/星魂" & "光導") + BS13-X05 Ignore + BS11-X02 Cannot Brave
{
  const nonZodiac = mkUnit('u_plain', 'SD03-001', 0, 1); // 爬獣 (NOT 神星/光導/星魂)
  const zodiacUnit = mkUnit('u_zod', 'BS13-X01', 0, 1); // 光導・星竜
  const kirinUnit = mkUnit('u_kirin', 'BS13-X05', 0, 1); // 合体条件を無視して合体できる
  const darkNova = mkUnit('u_dnova', 'BS11-X02', 0, 1); // このスピリットは合体できない

  assert.equal(
    canBraveCombine(catalog['BS12-049'], nonZodiac, catalog).ok,
    false,
    'Zodiac Brave BS12-049 must REJECT Spirit without 神星/光導/星魂!'
  );
  assert.equal(
    canBraveCombine(catalog['BS12-049'], zodiacUnit, catalog).ok,
    true,
    'Zodiac Brave BS12-049 must ACCEPT 光導 Spirit!'
  );
  assert.equal(
    canBraveCombine(catalog['BS10-061'], kirinUnit, catalog).ok,
    true,
    'BS13-X05 must ignore BS10-061 vanilla-only Brave condition!'
  );
  assert.equal(
    canBraveCombine(catalog['SD03-010'], darkNova, catalog).ok,
    false,
    'BS11-X02 (このスピリットは合体できない) must reject all Braves!'
  );
  console.log('  OK Zodiac system Brave conditions, BS13-X05 ignore-condition, & BS11-X02 no-Brave!');
}

// 3b. Double Brave on BS13-X01 (光龍騎神サジット・アポロドラゴン)
{
  const st = makeReadyMainState(starterDecks[0], starterDecks[1], catalog, 0);
  const p0 = st.players[0];
  const p1 = st.players[1];
  p0.reserve = 10;
  p0.field = [mkUnit('sagit', 'BS13-X01', 0, 5)]; // Lv3 (13000 BP, 1 sym, Cost 8)
  p0.hand = [
    { uid: 'b1', cardId: 'SD03-010' }, // Cost 4, +3000 BP, 1 sym
    { uid: 'b2', cardId: 'BS10-062' }, // Cost 5, +5000 BP, 0 sym
  ];
  assert.equal(
    applyGameAction(st, 0, { type: 'SUMMON_SPIRIT', handUid: 'b1', initialCores: 0, targetUnitUid: 'sagit' }, catalog).ok,
    true
  );
  assert.equal(
    applyGameAction(st, 0, { type: 'SUMMON_SPIRIT', handUid: 'b2', initialCores: 0, targetUnitUid: 'sagit' }, catalog).ok,
    true
  );
  const sagit = p0.field[0];
  assert.equal(getAttachedBraves(sagit).length, 2, 'BS13-X01 must hold 2 Braves simultaneously!');
  assert.equal(getUnitCost(sagit, catalog), 8 + 4 + 5, 'Double Brave cost must sum Spirit + both Braves');
  assert.equal(
    getUnitBP(sagit, catalog, p0),
    (catalog['BS13-X01'].levels[2].bp ?? 0) +
      (catalog['SD03-010'].braveBp ?? 0) +
      (catalog['BS10-062'].braveBp ?? 0),
    'Double Brave BP must sum both Braves'
  );
  assert.equal(getUnitSymbols(sagit, catalog, p0), 1 + 1 + 0, 'Double Brave symbols must sum accurately');

  // Attack at Lv3 with 2 Braves -> destroys TWO opponent Spirits <= 10000 BP ("ブレイヴ1つにつき")!
  st.turnNumber = 2;
  st.phase = 'attack';
  p1.field = [mkUnit('e1', 'SD03-006', 1, 1), mkUnit('e2', 'SD03-006', 1, 1)]; // 4000 BP each
  assert.equal(applyGameAction(st, 0, { type: 'DECLARE_ATTACK', attackerUid: 'sagit' }, catalog).ok, true);
  assert.equal(p1.field.length, 0, 'BS13-X01 Lv3 with 2 Braves must destroy 2 opponent Spirits (BP<=10000)!');
  console.log('  OK BS13-X01 Double Brave (cost/BP/symbol sum + 2x destruction on attack)!');
}

// 3c. Designated Spirit Attack (指定アタック — SD03-006 & BS13-X01) + Leave-Field 0-Life-Damage Ruling
{
  const st = makeReadyMainState(starterDecks[0], starterDecks[1], catalog, 0);
  st.turnNumber = 2;
  st.phase = 'attack';
  const p0 = st.players[0];
  const p1 = st.players[1];

  p0.field = [mkUnit('apollo', 'BS13-X01', 0, 3)]; // Lv2 BP 10000, can designate ANY opponent Spirit (even exhausted!)
  p1.field = [mkUnit('exhausted_prey', 'SD03-006', 1, 1, { exhausted: true })]; // BP 4000, exhausted!

  assert.equal(
    applyGameAction(
      st,
      0,
      { type: 'DECLARE_ATTACK', attackerUid: 'apollo', designatedTargetUid: 'exhausted_prey' },
      catalog
    ).ok,
    true
  );
  // Pass Flash 1 -> exhausted_prey is FORCED to block -> enters Flash 2!
  applyGameAction(st, 1, { type: 'FLASH_PASS' }, catalog);
  applyGameAction(st, 0, { type: 'FLASH_PASS' }, catalog);
  assert.equal(st.battle.subStep, 'flash2', 'Designated target must automatically block and advance to Flash 2');
  assert.equal(st.battle.blockerUid, 'exhausted_prey');
  applyGameAction(st, 1, { type: 'FLASH_PASS' }, catalog);
  applyGameAction(st, 0, { type: 'FLASH_PASS' }, catalog);
  assert.equal(p1.field.length, 0, 'Designated prey must be destroyed in BP comparison');
  assert.equal(p1.life, 5, 'Blocked designated attack deals 0 life damage');

  // Official Ruling Test: If designated target leaves field during Flash 1, defender takes ZERO life damage!
  p0.field[0].exhausted = false;
  p1.field = [mkUnit('vanishing_prey', 'SD03-001', 1, 1)];
  p0.reserve = 5;
  p0.hand = [{ uid: 'burn_sp', cardId: 'BS12-084' }]; // Flash destroy lowest cost opponent spirit
  applyGameAction(
    st,
    0,
    { type: 'DECLARE_ATTACK', attackerUid: 'apollo', designatedTargetUid: 'vanishing_prey' },
    catalog
  );
  applyGameAction(st, 1, { type: 'FLASH_PASS' }, catalog);
  applyGameAction(st, 0, { type: 'PLAY_MAGIC', handUid: 'burn_sp', timing: 'flash' }, catalog);
  assert.equal(p1.field.length, 0);
  applyGameAction(st, 1, { type: 'FLASH_PASS' }, catalog);
  applyGameAction(st, 0, { type: 'FLASH_PASS' }, catalog);
  assert.equal(p1.life, 5, 'Official BS Ruling: Designated attack whose target left field must deal 0 life damage!');
  console.log('  OK Designated Spirit Attack (forced block + 0-life-damage when target leaves field)!');
}

// 3d. 【転召】(Ascension: BS08-X32 Cost5+/Void & BS05-007 Exhaust Substitute)
{
  const st = makeReadyMainState(starterDecks[3], starterDecks[0], catalog, 0);
  const p0 = st.players[0];
  p0.reserve = 10;
  p0.hand = [{ uid: 'woden', cardId: 'BS08-X32' }]; // 【転召：コスト5以上/ボイド】

  // Without a Cost 5+ Spirit on field -> MUST fail!
  p0.field = [mkUnit('small', 'SD03-001', 0, 1)]; // Cost 0
  const noTrib = applyGameAction(st, 0, { type: 'SUMMON_SPIRIT', handUid: 'woden', initialCores: 1 }, catalog);
  assert.equal(noTrib.ok, false, 'Ascension must fail when no Cost 5+ Spirit is on field');

  // With BS05-007 (Cost 6, exhaust-substitute for Ascension!) -> BS05-007 exhausts and survives with its cores!
  p0.field = [mkUnit('rosso', 'BS05-007', 0, 2)];
  const subAsc = applyGameAction(
    st,
    0,
    { type: 'SUMMON_SPIRIT', handUid: 'woden', initialCores: 1, ascensionUnitUid: 'rosso' },
    catalog
  );
  assert.equal(subAsc.ok, true, subAsc.error);
  assert.equal(p0.field.length, 2, 'BS05-007 must survive Ascension by exhausting itself!');
  assert.equal(p0.field[0].exhausted, true);

  // Normal Ascension sends tribute's cores to Void and annihilates tribute!
  p0.reserve = 10;
  p0.hand = [{ uid: 'woden2', cardId: 'BS08-X32' }];
  p0.field = [mkUnit('trib6', 'SD03-006', 0, 2)]; // Cost 6, 2 normal cores
  const normAsc = applyGameAction(
    st,
    0,
    { type: 'SUMMON_SPIRIT', handUid: 'woden2', initialCores: 1, ascensionUnitUid: 'trib6' },
    catalog
  );
  assert.equal(normAsc.ok, true, normAsc.error);
  assert.equal(p0.field.length, 1, 'Normal Ascension tribute must annihilate after cores go to Void');
  assert.equal(p0.field[0].uid, 'woden2');
  assertSoulCoreInvariant(st, 'ascension');
  console.log('  OK 【転召】(Ascension requirement enforcement, Void core sacrifice, & BS05-007 exhaust substitute)!');
}

// 3e. 【氷壁】(Ice Wall Magic Negation) & Dual-Timing Magic + Deck-Open Top (SD03-015)
{
  const st = makeReadyMainState(starterDecks[0], starterDecks[3], catalog, 0);
  const p0 = st.players[0];
  const p1 = st.players[1];

  // Test SD03-015 Main vs Flash & Deck-Top remainder first (no Ice Wall on P1 yet)
  p0.reserve = 20;
  p0.deck = [
    { uid: 'd1', cardId: 'SD03-001' }, // drawn 1
    { uid: 'd2', cardId: 'SD03-001' }, // drawn 2
    { uid: 'd3', cardId: 'SD03-006' }, // opened non-brave 1 -> must return to DECK TOP!
    { uid: 'd4', cardId: 'SD03-010' }, // opened brave -> added to hand!
    { uid: 'd5', cardId: 'SD03-006' }, // opened non-brave 2 -> must return to DECK TOP!
  ];
  p0.trash = [];
  p0.hand = [{ uid: 'bdraw', cardId: 'SD03-015' }];
  assert.equal(
    applyGameAction(st, 0, { type: 'PLAY_MAGIC', handUid: 'bdraw', timing: 'main' }, catalog).ok,
    true
  );
  assert.equal(p0.deck.length, 2, 'SD03-015 must return the 2 non-Brave opened cards to Deck Top, NOT Trash!');
  assert.equal(p0.trash.length, 1, 'Only SD03-015 itself should be in Trash');

  // Test SD03-015 Flash effect in Main Step!
  p0.field = [mkUnit('sp_buff', 'SD03-001', 0, 1)]; // BP 1000
  p0.hand = [{ uid: 'bdraw2', cardId: 'SD03-015' }];
  assert.equal(
    applyGameAction(
      st,
      0,
      { type: 'PLAY_MAGIC', handUid: 'bdraw2', timing: 'flash', targetUid: 'sp_buff', targetOwner: 0 },
      catalog
    ).ok,
    true
  );
  assert.equal(getUnitBP(p0.field[0], catalog, p0), 3000, 'Dual-timing Magic Flash mode in Main Step must grant BP+2000!');

  // Now place BS08-X32 (【氷壁：全色】) on P1's field -> P0's next Magic is NEGATED!
  p1.field = [mkUnit('woden_wall', 'BS08-X32', 1, 1)];
  const handCountBefore = p0.hand.length;
  p0.deck = [
    { uid: 'x1', cardId: 'SD03-001' },
    { uid: 'x2', cardId: 'SD03-001' },
  ];
  p0.hand.push({ uid: 'negated_draw', cardId: 'SD03-015' });
  assert.equal(
    applyGameAction(st, 0, { type: 'PLAY_MAGIC', handUid: 'negated_draw', timing: 'main' }, catalog).ok,
    true
  );
  assert.equal(p1.field[0].exhausted, true, 'BS08-X32 must exhaust to activate 【氷壁】');
  assert.equal(p0.hand.length, handCountBefore, 'Negated SD03-015 must NOT draw any cards!');
  console.log('  OK Dual-timing Magic in Main Step, Deck-Top open remainder, & 【氷壁】Magic negation!');
}

// 3f. 【呪擊】(Curse) vs 【装甲：紫】 & BS13-011 Colorless Bypass!
{
  const st = makeReadyMainState(starterDecks[1], starterDecks[3], catalog, 0);
  st.turnNumber = 2;
  st.phase = 'attack';
  const p0 = st.players[0];
  const p1 = st.players[1];

  //Lv1 BS13-011 (Purple, BP 2000, 【呪撃】, NOT colorless at Lv1) vs White blocker with 【重装甲：紫/緑/白/黄】 (BS13-X04, BP 6000)
  p0.field = [mkUnit('naga_lv1', 'BS13-011', 0, 1)];
  p1.field = [mkUnit('leo_armor', 'BS13-X04', 1, 1)];
  applyGameAction(st, 0, { type: 'DECLARE_ATTACK', attackerUid: 'naga_lv1' }, catalog);
  applyGameAction(st, 1, { type: 'FLASH_PASS' }, catalog);
  applyGameAction(st, 0, { type: 'FLASH_PASS' }, catalog);
  applyGameAction(st, 1, { type: 'DECLARE_BLOCK', blockerUid: 'leo_armor' }, catalog);
  applyGameAction(st, 1, { type: 'FLASH_PASS' }, catalog);
  applyGameAction(st, 0, { type: 'FLASH_PASS' }, catalog);
  assert.equal(p1.field.length, 1, '【重装甲：紫】MUST protect blocker from Lv1 Purple 【呪撃】!');

  // Now Lv2 BS13-011 (3 cores -> Lv2: "このスピリットの色を無いものとして扱う" colorless!) vs refreshed BS13-X04!
  p1.field[0].exhausted = false;
  p0.field = [mkUnit('naga_lv2', 'BS13-011', 0, 3)]; // Lv2 BP 4000 + Colorless on attack!
  applyGameAction(st, 0, { type: 'DECLARE_ATTACK', attackerUid: 'naga_lv2' }, catalog);
  applyGameAction(st, 1, { type: 'FLASH_PASS' }, catalog);
  applyGameAction(st, 0, { type: 'FLASH_PASS' }, catalog);
  applyGameAction(st, 1, { type: 'DECLARE_BLOCK', blockerUid: 'leo_armor' }, catalog);
  applyGameAction(st, 1, { type: 'FLASH_PASS' }, catalog);
  applyGameAction(st, 0, { type: 'FLASH_PASS' }, catalog);
  assert.equal(p1.field.length, 0, 'Colorless Lv2 BS13-011 【呪撃】MUST bypass 【重装甲：紫】and destroy BS13-X04!');
  console.log('  OK 【呪擊】blocked by 【装甲：紫】 & bypassed by BS13-011 Lv2 Colorless effect!');
}

// 3g. Block Restrictions (BS01-003), Attack Restrictions (BS12-X05), & Field Life Protection (BS09-031)
{
  const terrasaberLv1 = mkUnit('ts1', 'BS01-003', 1, 1); // [Lv1]『相手のアタックステップ』ブロックできない
  const terrasaberLv2 = mkUnit('ts2', 'BS01-003', 1, 3); // Lv2 CAN block!
  assert.equal(unitCannotBlock(terrasaberLv1, catalog), true, 'BS01-003 at Lv1 must NOT be able to block!');
  assert.equal(unitCannotBlock(terrasaberLv2, catalog), false, 'BS01-003 at Lv2 CAN block!');

  const st = makeReadyMainState(starterDecks[0], starterDecks[4], catalog, 0);
  st.turnNumber = 2;
  st.phase = 'attack';
  const p0 = st.players[0];
  const p1 = st.players[1];

  // BS12-X05 (相手のコスト2/3/5/7/11のスピリットはアタックできない) + BS09-031 (BP3000以下のアタックではライフは減らされない)
  p0.field = [
    mkUnit('cost2_locked', 'BS13-002', 0, 1), // Cost 2 -> locked by BS12-X05!
    mkUnit('cost0_weak', 'SD03-001', 0, 1), // Cost 0, BP 1000 -> can attack, but blocked from reducing life by BS09-031!
  ];
  p1.field = [
    mkUnit('virgo', 'BS12-X05', 1, 1, { exhausted: true }),
    mkUnit('turtle', 'BS09-031', 1, 1, { exhausted: true }),
  ];

  const lockedAtk = applyGameAction(st, 0, { type: 'DECLARE_ATTACK', attackerUid: 'cost2_locked' }, catalog);
  assert.equal(lockedAtk.ok, false, 'BS12-X05 must prevent opponent Cost 2 Spirit from attacking!');

  const weakAtk = applyGameAction(st, 0, { type: 'DECLARE_ATTACK', attackerUid: 'cost0_weak' }, catalog);
  assert.equal(weakAtk.ok, true);
  applyGameAction(st, 1, { type: 'FLASH_PASS' }, catalog);
  applyGameAction(st, 0, { type: 'FLASH_PASS' }, catalog);
  applyGameAction(st, 1, { type: 'DECLARE_BLOCK', blockerUid: null }, catalog);
  assert.equal(p1.life, 5, 'BS09-031 must prevent Life damage from BP<=3000 attacker!');
  console.log('  OK Block restrictions (BS01-003), Attack restrictions (BS12-X05), & Field Life protection (BS09-031)!');
}

// =========================================================================
// 4. FULL AI-VS-AI MATCHUPS ACROSS ALL 6 ZODIAC DECKS + SOUL CORE INVARIANT
// =========================================================================
console.log('\n--- Simulating Full Matches Across All 6 Zodiac Starter Decks (Checking Soul Core Invariant Every Step!) ---');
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
  assertSoulCoreInvariant(st, `sim_${i}_${j}_init`);
  let steps = 0;
  while (st.winner === null && steps < 400) {
    let acted = false;
    for (const idx of [0, 1]) {
      const act = computeAIAction(st, idx, catalog);
      if (act) {
        const r = applyGameAction(st, idx, act, catalog);
        assert(r.ok, `Match ${i}v${j} failed at step ${steps}: ${JSON.stringify(act)} -> ${r.error}`);
        assertSoulCoreInvariant(st, `sim_${i}_${j}_step_${steps}_${act.type}`);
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
    } (Soul Core invariant held across all ${steps} steps!)`
  );
}

console.log('\nALL GAME-RULE & CARD-RULE AUDIT VERIFICATION TESTS PASSED!');
