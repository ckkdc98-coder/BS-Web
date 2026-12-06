import { GameAction, GameState, PlayerIndex } from './types.js';
import {
  CardCatalog,
  calculateActualCost,
  canBraveCombine,
  canServeAsAscensionTribute,
  getActiveUnitClauses,
  getDesignatedAttackFilter,
  getTotalPayableCores,
  getUnitAttackRestriction,
  getUnitBP,
  getUnitColors,
  getUnitSymbols,
  hasArmorAgainst,
  hasAscensionExhaustSubstitute,
  parseAscensionRequirement,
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

  // 1. 起始調度（嚴格遵守先攻先決定、後攻後決定的官方順序！）
  if (state.phase === 'mulligan' && !ai.mulliganDone) {
    if (aiIndex !== state.firstPlayer && !state.players[state.firstPlayer].mulliganDone) {
      return null;
    }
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
    const avail = getTotalPayableCores(ai, catalog, state);
    const keep = ai.reserve >= lv1 && avail >= lv1;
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
            /アタックステップを終了|ライフは減らない|ライフは0にならない|ライフは減らされない|破壊|疲労|手札に戻す|BP[+＋]/.test(
              txt
            ) &&
            (ai.life <= 2 || blocker !== undefined)
          ) {
            return {
              type: 'PLAY_MAGIC',
              handUid: inst.uid,
              timing: 'flash',
              targetUid: /BP[+＋]/.test(txt) ? blocker?.uid : attacker.uid,
              targetOwner: /BP[+＋]/.test(txt) ? aiIndex : oppIndex,
            };
          }
        }
      }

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
          const txt = card.effectsJa.join(' ');
          if (/BP[+＋]|破壊/.test(txt)) {
            return {
              type: 'PLAY_MAGIC',
              handUid: inst.uid,
              timing: 'flash',
              targetUid: /BP[+＋]/.test(txt) ? attacker.uid : blocker.uid,
              targetOwner: /BP[+＋]/.test(txt) ? aiIndex : oppIndex,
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
    const atkBp = attacker ? bpOf(attacker) : undefined;
    const refreshed = ai.field.filter(
      (u) =>
        !u.exhausted &&
        !unitCannotBlock(u, catalog, atkBp, ai) &&
        (state.battle.unblockableMaxBp === null || bpOf(u) > state.battle.unblockableMaxBp)
    );
    if (!attacker || refreshed.length === 0 || attacker.cannotBeBlockedBattle) {
      return { type: 'DECLARE_BLOCK', blockerUid: null };
    }

    const attackerBpVal = bpOf(attacker);
    const atkDmg = getUnitSymbols(attacker, catalog, opp);

    const winners = refreshed
      .filter((u) => bpOf(u) > attackerBpVal)
      .sort((a, b) => bpOf(a) - bpOf(b));
    if (winners.length > 0) {
      return { type: 'DECLARE_BLOCK', blockerUid: winners[0].uid };
    }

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
    // 5a. 配置低費核心卡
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

    // 5b. 直接合體召喚合體卡（支援雙重合體 BS13-X01 與合體條件檢查！）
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

    // 5c. 召喚靈魂卡（含【転召】條件與祭品檢查！）
    const oppForbidsSpiritBrave = opp.field.some((u) =>
      getActiveUnitClauses(u, catalog).some(({ clause }) =>
        /相手は、ブレイヴをスピリット状態にできない/.test(clause.body)
      )
    );

    if (ai.field.length < 5) {
      const spiritChoices = ai.hand
        .map((inst) => {
          const card = catalog[inst.cardId];
          if (!card || (card.category !== 'spirit' && card.category !== 'brave')) return null;
          if (card.category === 'brave' && oppForbidsSpiritBrave) return null;
          const cost = calculateActualCost(card, ai, catalog);
          const lv1 = card.levels[0]?.core ?? 1;
          if (ai.reserve < cost + lv1) return null;

          const ascReq = parseAscensionRequirement(card);
          let ascUid: string | undefined;
          if (ascReq) {
            const cands = ai.field.filter(
              (u) =>
                canServeAsAscensionTribute(u, ascReq, catalog, state) &&
                (hasAscensionExhaustSubstitute(u, catalog) ||
                  !(u.hasSoulCore && ascReq.destination === 'void' && ai.reserve - cost <= 0))
            );
            if (cands.length === 0) return null;
            ascUid = cands.sort((a, b) => a.cores - b.cores)[0].uid;
          }
          return { inst, card, cost, lv1, ascUid };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
        .sort((a, b) => b.card.cost - a.card.cost);

      if (spiritChoices.length > 0) {
        const best = spiritChoices[0];
        return {
          type: 'SUMMON_SPIRIT',
          handUid: best.inst.uid,
          initialCores: best.lv1,
          ascensionUnitUid: best.ascUid,
        };
      }
    }

    // 5d. 將多餘能量分配升級主力靈魂卡至 Lv2/Lv3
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

    // 5e. 使用主要階段抽牌／補能量魔法
    for (const inst of ai.hand) {
      const card = catalog[inst.cardId];
      if (!card || card.category !== 'magic') continue;
      if (!getMagicTimings(card).hasMain) continue;
      const cost = calculateActualCost(card, ai, catalog);
      if (cost <= ai.reserve && /ドロー|ボイドからコア/.test(card.effectsJa.join(' '))) {
        return { type: 'PLAY_MAGIC', handUid: inst.uid, timing: 'main' };
      }
    }

    // 5f. 場上未合體合體卡進行合體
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

  // 6. 攻擊階段決策（嚴格排除持有無法攻擊限制的靈魂卡，並支援智慧「指定攻擊」！）
  if (state.phase === 'attack' && state.battle.subStep === 'idle') {
    const attackers = ai.field
      .filter((u) => !u.exhausted && getUnitAttackRestriction(u, state, catalog) === null)
      .sort((a, b) => bpOf(b) - bpOf(a));

    if (attackers.length === 0) {
      return { type: 'END_ATTACK_STEP' };
    }

    const oppMaxRefreshedBp = Math.max(
      0,
      ...opp.field.filter((u) => !u.exhausted).map((u) => bpOf(u))
    );

    const goodAttacker = attackers.find(
      (u) =>
        bpOf(u) >= oppMaxRefreshedBp ||
        opp.field.filter((f) => !f.exhausted).length === 0 ||
        attackers.length >= 2 ||
        opp.life <= getUnitSymbols(u, catalog, ai)
    );

    if (goodAttacker) {
      // 若具備指定攻擊（如太陽龍／光龍騎神）且對手生命充裕、場上有高威脅但 BP 較低的靈魂卡，優先指定獵殺！
      const desFilter = getDesignatedAttackFilter(goodAttacker, ai, catalog);
      if (desFilter && opp.life > getUnitSymbols(goodAttacker, catalog, ai)) {
        const atkColors = getUnitColors(goodAttacker, catalog);
        const snipeTarget = opp.field
          .filter(
            (t) =>
              desFilter(t) &&
              bpOf(t) < bpOf(goodAttacker) &&
              !hasArmorAgainst(t, atkColors, catalog, opp) &&
              (catalog[t.cardId]?.cost ?? 0) >= 5
          )
          .sort((a, b) => (catalog[b.cardId]?.cost ?? 0) - (catalog[a.cardId]?.cost ?? 0))[0];
        if (snipeTarget) {
          return {
            type: 'DECLARE_ATTACK',
            attackerUid: goodAttacker.uid,
            designatedTargetUid: snipeTarget.uid,
          };
        }
      }
      return { type: 'DECLARE_ATTACK', attackerUid: goodAttacker.uid };
    }

    return { type: 'END_ATTACK_STEP' };
  }

  return null;
}
