#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyGameAction,
  computeAIAction,
  createInitialGameState,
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

// 2. Verify Turn 1 Special Rule (skip Core & Attack) + Full AI vs AI Battle Simulation
const state = createInitialGameState({
  matchId: 'verify_001',
  p0: { id: 'p0', name: '馬神彈', isAI: true, deck: starterDecks[0] },
  p1: { id: 'p1', name: '巴羅涅', isAI: true, deck: starterDecks[3] },
  firstPlayer: 0,
});

assert.equal(state.turnNumber, 1);
assert.equal(state.phase, 'main');
assert.equal(state.players[0].life, 5);
assert.equal(state.players[0].reserve, 4, 'Turn 1 must skip Core step (keep initial 3+1 cores)');
assert.equal(state.players[0].reserveHasSoulCore, true);
assert.equal(state.players[0].hand.length, 5, '4 opening + 1 draw');

// Test state masking hides opponent hand
const masked0 = maskGameState(state, 0);
assert.equal(masked0.players[0].hand.length, 5);
assert.equal(masked0.players[1].hand.length, 0);
assert.equal(masked0.players[1].handCount, 4);

// Simulate up to 250 AI actions until a winner emerges
let steps = 0;
while (state.winner === null && steps < 250) {
  let acted = false;
  for (const idx of [0, 1]) {
    const act = computeAIAction(state, idx, catalog);
    if (act) {
      const res = applyGameAction(state, idx, act, catalog);
      assert(res.ok, `AI action failed at step ${steps}: ${JSON.stringify(act)} -> ${res.error}`);
      acted = true;
      steps += 1;
      break;
    }
  }
  assert(acted, `Stalled at turn ${state.turnNumber} phase ${state.phase} subStep ${state.battle.subStep}`);
}

console.log(
  `Simulated ${steps} actions across ${state.turnNumber} turns! Winner: ${
    state.winner !== null ? state.players[state.winner].name : 'ongoing'
  } (${state.winReason ?? 'life: ' + state.players[0].life + ' vs ' + state.players[1].life})`
);
console.log('ALL ENGINE VERIFICATION CHECKS PASSED!');
