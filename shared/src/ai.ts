import { GameAction, GameState, PlayerIndex } from './types.js';
import {
  CardCatalog,
  calculateActualCost,
  canBraveCombine,
  getUnitBP,
  getUnitSymbols,
  unitCannotBlock,
} from './rules.js';
import { getMagicTimings, isSwiftCard } from './effects.js';

/**
 * 計算 AI 玩家的下一步最佳決策（回傳 null 表示目前無須 AI 行動）
 */
export function computeAIAction(
  state: GameState,
  aiIndex: PlayerIndex,
  catalog: CardCatalog
): GameAction | null {
  if (state.winner !== null) return null;

  const ai = state.players[aiIndex];
  const oppIndex: PlayerIndex = aiIndex === 0 ? 1 : 0;
  const opp = state.players[oppIndex];
  const ctx = { activePlayer: state.activePlayer, phase: state.phase };
  const bpOf = (u: typeof ai.field[0]) =>
    getUnitBP(u, catalog, state.players[u.owner], ctx);

  // 1. 起始調度
  if (state.phase === 'mulligan' && !ai.mulliganDone) {
    const lowCostCount = ai.hand.filter((c) => (catalog[c.cardId]?.cost ?? 9) <= 4).length;
    return { type: 'MULLIGAN', keep: lowCostCount >= 1 };
  }

  // 2. 合體離場選擇
  if (
    state.battle.subStep === 'brave_leave_choice' &&
    state.battle.pendingBraveLeave?.playerIndex === aiIndex
  ) {
    const bCard = catalog[state.battle.pendingBraveLeave.brave.cardId];
    const lv1 = bCard?.levels[0]?.core ?? 1;
    const keep = ai.reserve >= lv1;
    return { type: 'RESOLVE_BRAVE_LEAVE', keepOnField: keep, coresFromReserve: lv1 };
  }

  // 3. 靈動時機
  if (
    state.phase === 'attack' &&
    (state.battle.subStep === 'flash1' || state.battle.subStep === 'flash2') &&
    state.battle.flashTurn === aiIndex
  ) {
    const isDefender = state.activePlayer !== aiIndex;
    const attacker = state.players[state.activePlayer].field.find(
      (u) => u.uid === state.battle.attackerUid
    );
    const blocker = state.players[state.activePlayer === 0 ? 1 : 0].field.find(
      (u) => u.uid === state.battle.blockerUid
    );

    // 若防守方快要輸或場上沒有阻擋者，嘗試使用防禦魔法或神速
    if (isDefender && attacker) {
      if (!state.battle.defenderMagicLocked) {
        for (const inst of ai.hand) {
          const card = catalog[inst.cardId];
          if (!card || card.category !== 'magic') continue;
          if (!getMagicTimings(card).hasFlash) continue;
          const cost = calculateActualCost(card, ai, catalog);
          if (cost > ai.reserve) continue;
          const txt = card.effectsJa.join(' ');
          if (
            /アタックステップを終了|ライフは減らない|破壊|疲労|手札に戻す|BP\+/.test(txt) &&
            (ai.life <= 2 || blocker !== undefined)
          ) {
            return {
              type: 'PLAY_MAGIC',
              handUid: inst.uid,
              timing: 'flash',
              targetUid: /BP\+/.test(txt) ? blocker?.uid : attacker.uid,
              targetOwner: /BP\+/.test(txt) ? aiIndex : oppIndex,
            };
          }
        }
      }

      // 若沒有阻擋者且有【神速】，緊急召喚阻擋
      const hasRefreshed = ai.field.some((u) => !u.exhausted);
      if (!hasRefreshed && state.battle.subStep === 'flash1') {
        for (const inst of ai.hand) {
          const card = catalog[inst.cardId];
          if (!card || !isSwiftCard(card)) continue;
          const cost = calculateActualCost(card, ai, catalog);
          const lv1 = card.levels[0]?.core ?? 1;
          if (ai.reserve >= cost + lv1) {
            return {
              type: 'FLASH_SWIFT_SUMMON',
              handUid: inst.uid,
              initialCores: lv1,
            };
          }
        }
      }
    }

    // 攻擊方在被阻擋且 BP 略遜時，嘗試使用 BP+ 靈動魔法反殺
    if (!isDefender && attacker && blocker) {
      const atkBp = bpOf(attacker);
      const blkBp = bpOf(blocker);
      if (atkBp <= blkBp) {
        for (const inst of ai.hand) {
          const card = catalog[inst.cardId];
          if (!card || card.category !== 'magic') continue;
          if (!getMagicTimings(card).hasFlash) continue;
          const cost = calculateActualCost(card, ai, catalog);
          if (cost > ai.reserve) continue;
          if (/BP\+|破壊/.test(card.effectsJa.join(' '))) {
            return {
              type: 'PLAY_MAGIC',
              handUid: inst.uid,
              timing: 'flash',
              targetUid: /BP\+/.test(card.effectsJa.join(' ')) ? attacker.uid : blocker.uid,
              targetOwner: /BP\+/.test(card.effectsJa.join(' ')) ? aiIndex : oppIndex,
            };
          }
        }
      }
    }

    return { type: 'FLASH_PASS' };
  }

  // 4. 宣告阻擋
  if (state.phase === 'attack' && state.battle.subStep === 'block' && state.activePlayer !== aiIndex) {
    const attacker = opp.field.find((u) => u.uid === state.battle.attackerUid);
    const refreshed = ai.field.filter(
      (u) =>
        !u.exhausted &&
        !unitCannotBlock(u, catalog) &&
        (state.battle.unblockableMaxBp === null || bpOf(u) > state.battle.unblockableMaxBp)
    );
    if (!attacker || refreshed.length === 0 || attacker.cannotBeBlockedBattle) {
      return { type: 'DECLARE_BLOCK', blockerUid: null };
    }

    const atkBp = bpOf(attacker);
    const atkDmg = getUnitSymbols(attacker, catalog);

    // 找能擊敗攻擊者的最小 BP 阻擋者
    const winners = refreshed
      .filter((u) => bpOf(u) > atkBp)
      .sort((a, b) => bpOf(a) - bpOf(b));
    if (winners.length > 0) {
      return { type: 'DECLARE_BLOCK', blockerUid: winners[0].uid };
    }

    // 若生命值吃下傷害就會輸，或對手發動【激突】，強制以最弱者阻擋
    if (ai.life <= atkDmg || state.battle.clashActive) {
      const cheapest = [...refreshed].sort((a, b) => bpOf(a) - bpOf(b));
      return { type: 'DECLARE_BLOCK', blockerUid: cheapest[0].uid };
    }

    return { type: 'DECLARE_BLOCK', blockerUid: null };
  }

  // 以下僅限 AI 自己的回合
  if (state.activePlayer !== aiIndex) return null;

  // 5. 主要階段決策
  if (state.phase === 'main') {
    // 5a. 先配置低費核心卡（最多同時 2 張以維持節奏）
    if (ai.nexuses.length < 2) {
      const nexCandidate = ai.hand
        .map((inst) => ({ inst, card: catalog[inst.cardId] }))
        .filter((x) => x.card?.category === 'nexus')
        .sort(
          (a, b) =>
            calculateActualCost(a.card, ai, catalog) -
            calculateActualCost(b.card, ai, catalog)
        )[0];

      if (nexCandidate) {
        const cost = calculateActualCost(nexCandidate.card, ai, catalog);
        if (cost <= ai.reserve && (ai.field.length > 0 || ai.reserve - cost >= 2)) {
          return { type: 'DEPLOY_NEXUS', handUid: nexCandidate.inst.uid, initialCores: 0 };
        }
      }
    }

    // 5b. 優先嘗試直接合體召喚合體卡（Brave！）
    for (const inst of ai.hand) {
      const card = catalog[inst.cardId];
      if (!card || card.category !== 'brave') continue;
      const cost = calculateActualCost(card, ai, catalog);
      if (cost > ai.reserve) continue;
      const target = ai.field.find((u) => canBraveCombine(card, u, catalog).ok);
      if (target) {
        return {
          type: 'SUMMON_SPIRIT',
          handUid: inst.uid,
          initialCores: 0,
          targetUnitUid: target.uid,
        };
      }
    }

    // 5c. 召喚手牌中能負擔的最強靈魂卡（場上最多維持 5 體避免耗乾能量）
    if (ai.field.length < 5) {
      const spiritChoices = ai.hand
        .map((inst) => {
          const card = catalog[inst.cardId];
          if (!card || (card.category !== 'spirit' && card.category !== 'brave')) return null;
          const cost = calculateActualCost(card, ai, catalog);
          const lv1 = card.levels[0]?.core ?? 1;
          if (ai.reserve < cost + lv1) return null;
          return { inst, card, cost, lv1 };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
        .sort((a, b) => b.card.cost - a.card.cost);

      if (spiritChoices.length > 0) {
        const best = spiritChoices[0];
        return {
          type: 'SUMMON_SPIRIT',
          handUid: best.inst.uid,
          initialCores: best.lv1,
        };
      }
    }

    // 5d. 若預備區有多餘能量，優先將能量分配給最高費靈魂卡升級到 Lv2/Lv3（留 2 顆能量備用靈動魔法）
    if (ai.reserve > 2 && ai.field.length > 0) {
      const sortedUnits = [...ai.field].sort(
        (a, b) => (catalog[b.cardId]?.cost ?? 0) - (catalog[a.cardId]?.cost ?? 0)
      );
      for (const u of sortedUnits) {
        const card = catalog[u.cardId];
        if (!card) continue;
        const nextRow = card.levels.find((l) => l.core > u.cores);
        if (nextRow) {
          const need = nextRow.core - u.cores;
          if (ai.reserve - need >= 1) {
            return {
              type: 'MOVE_CORE',
              from: { zone: 'reserve' },
              to: { zone: 'unit', uid: u.uid },
              amount: need,
            };
          }
        }
      }
    }

    // 5e. 嘗試使用主要階段抽牌／補能量魔法
    for (const inst of ai.hand) {
      const card = catalog[inst.cardId];
      if (!card || card.category !== 'magic') continue;
      if (!getMagicTimings(card).hasMain) continue;
      const cost = calculateActualCost(card, ai, catalog);
      if (cost <= ai.reserve && /ドロー|ボイドからコア/.test(card.effectsJa.join(' '))) {
        return { type: 'PLAY_MAGIC', handUid: inst.uid, timing: 'main' };
      }
    }

    // 5f. 若場上有未合體合體卡且有可合體對象，合體！
    for (const bUnit of ai.field) {
      const bCard = catalog[bUnit.cardId];
      if (!bCard || bCard.category !== 'brave') continue;
      const target = ai.field.find(
        (u) => u.uid !== bUnit.uid && canBraveCombine(bCard, u, catalog).ok
      );
      if (target) {
        return {
          type: 'BRAVE_ATTACH',
          braveUnitUid: bUnit.uid,
          targetUnitUid: target.uid,
        };
      }
    }

    return { type: 'NEXT_PHASE' };
  }

  // 6. 攻擊階段決策
  if (state.phase === 'attack' && state.battle.subStep === 'idle') {
    const attackers = ai.field
      .filter((u) => !u.exhausted)
      .sort((a, b) => getUnitBP(b, catalog) - getUnitBP(a, catalog));

    if (attackers.length === 0) {
      return { type: 'END_ATTACK_STEP' };
    }

    const oppMaxRefreshedBp = Math.max(
      0,
      ...opp.field.filter((u) => !u.exhausted).map((u) => getUnitBP(u, catalog))
    );

    // 只要比對手最強阻擋者強、或對手沒阻擋者、或我方數量多能強攻，就發動攻擊！
    const goodAttacker = attackers.find(
      (u) =>
        getUnitBP(u, catalog) >= oppMaxRefreshedBp ||
        opp.field.filter((f) => !f.exhausted).length === 0 ||
        attackers.length >= 2 ||
        opp.life <= getUnitSymbols(u, catalog)
    );

    if (goodAttacker) {
      return { type: 'DECLARE_ATTACK', attackerUid: goodAttacker.uid };
    }

    return { type: 'END_ATTACK_STEP' };
  }

  return null;
}
