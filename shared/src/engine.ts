import {
  BattleState,
  CardData,
  CardInstance,
  CoreLocation,
  DeckList,
  FieldNexus,
  FieldUnit,
  GameAction,
  GameLogEntry,
  GameState,
  MaskedPlayerState,
  PlayerIndex,
  PlayerState,
  PublicGameState,
} from './types.js';
import {
  CardCatalog,
  calculateActualCost,
  canBraveCombine,
  getTotalPayableCores,
  getUnitBP,
  getUnitCost,
  getUnitLevel,
  getUnitSymbols,
  unitCannotBlock,
} from './rules.js';
import {
  EffectContext,
  executeMagicCard,
  getAwakenType,
  getMagicTimings,
  getUndyingTriggerCosts,
  hasHolyLife,
  isSwiftCard,
  triggerOnAttackEffects,
  triggerOnBattleWinDestroy,
  triggerOnBlockEffects,
  triggerOnDeployNexusEffects,
  triggerOnDestructionEffects,
  triggerOnOpponentSpiritDestroyed,
  triggerOnSummonEffects,
  triggerStepEffects,
} from './effects.js';

function shuffle<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function createEmptyBattle(): BattleState {
  return {
    subStep: 'idle',
    attackerUid: null,
    blockerUid: null,
    flashTurn: 1,
    flashConsecutivePasses: 0,
    clashActive: false,
    curseActive: false,
    radianceActive: false,
    windstormCount: 0,
    endAttackStepPending: false,
    preventLifeDamage: false,
    defenderMagicLocked: false,
    unblockableMaxBp: null,
    usedMagicsThisBattle: [],
    pendingBraveLeave: null,
  };
}

function unitBpNow(state: GameState, unit: FieldUnit, catalog: CardCatalog): number {
  return getUnitBP(unit, catalog, state.players[unit.owner], {
    activePlayer: state.activePlayer,
    phase: state.phase,
  });
}

export interface CreateMatchInput {
  matchId: string;
  p0: { id: string; name: string; isAI: boolean; deck: DeckList };
  p1: { id: string; name: string; isAI: boolean; deck: DeckList };
  firstPlayer?: PlayerIndex;
}

export function createInitialGameState(
  input: CreateMatchInput,
  catalog?: CardCatalog
): GameState {
  let nextUid = 1;
  const expandDeck = (deck: DeckList): CardInstance[] => {
    const cards: CardInstance[] = [];
    for (const item of deck.cards) {
      for (let i = 0; i < item.count; i++) {
        cards.push({ uid: `c_${nextUid++}`, cardId: item.cardId });
      }
    }
    return shuffle(cards);
  };

  const makePlayer = (
    index: PlayerIndex,
    cfg: { id: string; name: string; isAI: boolean; deck: DeckList }
  ): PlayerState => {
    const deck = expandDeck(cfg.deck);
    const hand = deck.splice(0, 4);
    return {
      index,
      id: cfg.id,
      name: cfg.name,
      isAI: cfg.isAI,
      life: 5,
      lifeHasSoulCore: false,
      reserve: 4, // 3 normal cores + 1 Soul Core (Eternal Ver.17.0 P.9)
      reserveHasSoulCore: true,
      trashCores: 0,
      trashHasSoulCore: false,
      deck,
      hand,
      trash: [],
      field: [],
      nexuses: [],
      mulliganDone: cfg.isAI,
    };
  };

  const firstPlayer: PlayerIndex =
    input.firstPlayer ?? (Math.random() < 0.5 ? 0 : 1);

  const p0 = makePlayer(0, input.p0);
  const p1 = makePlayer(1, input.p1);

  const state: GameState = {
    matchId: input.matchId,
    turnNumber: 1,
    activePlayer: firstPlayer,
    firstPlayer,
    phase: 'mulligan',
    players: [p0, p1],
    battle: createEmptyBattle(),
    winner: null,
    winReason: null,
    logs: [],
    nextLogId: 1,
    nextUid,
  };

  addLog(
    state,
    null,
    `對戰開始！先攻玩家：${state.players[firstPlayer].name}。雙方已配置 5 點生命值、3 個一般能量＋1 個靈魂能量於預備區，並抽取 4 張起始手牌。`,
    'system'
  );

  if (p0.mulliganDone && p1.mulliganDone) {
    beginTurn(state, catalog);
  }

  return state;
}

export function maskGameState(
  state: GameState,
  viewerIndex: PlayerIndex | 'spectator'
): PublicGameState {
  const maskPlayer = (p: PlayerState): MaskedPlayerState => ({
    index: p.index,
    id: p.id,
    name: p.name,
    isAI: p.isAI,
    life: p.life,
    lifeHasSoulCore: p.lifeHasSoulCore,
    reserve: p.reserve,
    reserveHasSoulCore: p.reserveHasSoulCore,
    trashCores: p.trashCores,
    trashHasSoulCore: p.trashHasSoulCore,
    deckCount: p.deck.length,
    handCount: p.hand.length,
    hand: viewerIndex === p.index ? p.hand : [],
    trash: p.trash,
    field: p.field,
    nexuses: p.nexuses,
    mulliganDone: p.mulliganDone,
  });

  return {
    ...state,
    viewerIndex,
    players: [maskPlayer(state.players[0]), maskPlayer(state.players[1])],
  };
}

function addLog(
  state: GameState,
  player: PlayerIndex | null,
  text: string,
  kind: GameLogEntry['kind'] = 'action'
): void {
  state.logs.push({
    id: state.nextLogId++,
    turn: state.turnNumber,
    phase: state.phase,
    player,
    text,
    kind,
  });
  if (state.logs.length > 160) {
    state.logs.splice(0, state.logs.length - 160);
  }
}

function checkWinner(state: GameState): boolean {
  if (state.winner !== null) return true;
  if (state.players[0].life <= 0) {
    state.winner = 1;
    state.winReason = `${state.players[0].name} 的生命值歸零！`;
    addLog(state, 1, `勝負已分！${state.players[1].name} 獲得勝利（對手生命值歸零）！`, 'system');
    return true;
  }
  if (state.players[1].life <= 0) {
    state.winner = 0;
    state.winReason = `${state.players[1].name} 的生命值歸零！`;
    addLog(state, 0, `勝負已分！${state.players[0].name} 獲得勝利（對手生命值歸零）！`, 'system');
    return true;
  }
  return false;
}

function drawCards(state: GameState, pIdx: PlayerIndex, count: number): number {
  const p = state.players[pIdx];
  let drawn = 0;
  for (let i = 0; i < count; i++) {
    const card = p.deck.shift();
    if (!card) break;
    p.hand.push(card);
    drawn += 1;
  }
  return drawn;
}

function millCards(state: GameState, pIdx: PlayerIndex, count: number): number {
  const p = state.players[pIdx];
  let milled = 0;
  for (let i = 0; i < count; i++) {
    const card = p.deck.shift();
    if (!card) break;
    p.trash.unshift(card);
    milled += 1;
  }
  return milled;
}

/**
 * 依據官方規則（Eternal Ver.17.0 P.19-21）自動推進 開始→能量→抽牌→回復→主要階段
 */
function beginTurn(state: GameState, catalog?: CardCatalog): void {
  const pIdx = state.activePlayer;
  const p = state.players[pIdx];
  const oppIdx: PlayerIndex = pIdx === 0 ? 1 : 0;

  state.phase = 'start';
  addLog(state, pIdx, `─── 第 ${state.turnNumber} 回合：${p.name} 的回合 ───`, 'system');

  // 勝利條件：開始階段時牌組為 0 張則落敗（P.6）
  if (p.deck.length === 0) {
    state.winner = oppIdx;
    state.winReason = `${p.name} 於開始階段時牌組為 0 張！`;
    addLog(state, oppIdx, `勝負已分！${state.players[oppIdx].name} 獲得勝利（對手牌組耗盡）！`, 'system');
    return;
  }

  // 觸發開始階段場地效果
  if (catalog) {
    triggerStepEffects(state, pIdx, 'start', catalog, (pi, card, unit) =>
      makeEffectCtx(state, catalog, pi, card, { sourceUnit: unit })
    );
    if (checkWinner(state)) return;
  }

  // 能量階段（第 1 回合跳過！）
  if (state.turnNumber === 1) {
    addLog(state, pIdx, `第 1 回合特例：跳過能量階段。`, 'system');
  } else {
    state.phase = 'core';
    p.reserve += 1;
    addLog(state, pIdx, `【能量階段】從空間獲得 1 個能量至預備區（預備區：${p.reserve}）。`, 'system');
  }

  // 抽牌階段
  state.phase = 'draw';
  const drawn = drawCards(state, pIdx, 1);
  addLog(state, pIdx, `【抽牌階段】抽了 ${drawn} 張牌（牌組剩餘 ${p.deck.length} 張）。`, 'system');
  if (catalog) {
    triggerStepEffects(state, pIdx, 'draw', catalog, (pi, card, unit) =>
      makeEffectCtx(state, catalog, pi, card, { sourceUnit: unit })
    );
    if (checkWinner(state)) return;
  }

  // 回復階段
  state.phase = 'refresh';
  for (const u of p.field) {
    u.exhausted = false;
    u.assaultUsedThisTurn = 0;
  }
  for (const n of p.nexuses) {
    n.exhausted = false;
  }
  const returned = p.trashCores;
  if (returned > 0) {
    p.reserve += returned;
    if (p.trashHasSoulCore) {
      p.reserveHasSoulCore = true;
      p.trashHasSoulCore = false;
    }
    p.trashCores = 0;
  }
  addLog(
    state,
    pIdx,
    `【回復階段】場地卡牌全數回復，廢棄區 ${returned} 個能量返回預備區（目前預備區：${p.reserve}）。`,
    'system'
  );

  state.phase = 'main';
  state.battle = createEmptyBattle();
}

function endTurn(state: GameState, catalog?: CardCatalog): void {
  const pIdx = state.activePlayer;
  state.phase = 'end';

  // 觸發結束階段場地效果
  if (catalog) {
    triggerStepEffects(state, pIdx, 'end', catalog, (pi, card, unit) =>
      makeEffectCtx(state, catalog, pi, card, { sourceUnit: unit })
    );
    if (checkWinner(state)) return;
  }

  for (const player of state.players) {
    for (const u of player.field) {
      u.tempBpTurn = 0;
      u.tempBpBattle = 0;
      u.tempSymbolsTurn = 0;
      u.tempKeywordsTurn = [];
      u.cannotBeBlockedBattle = false;
      u.assaultUsedThisTurn = 0;
    }
  }
  state.battle = createEmptyBattle();
  addLog(state, pIdx, `【結束階段】本回合暫時效果解除，回合結束。`, 'system');

  state.activePlayer = pIdx === 0 ? 1 : 0;
  state.turnNumber += 1;
  beginTurn(state, catalog);
}

/**
 * 從預備區／場地支付費用至廢棄區（可選擇是否延後消滅判定以符合召喚待機規則）
 */
function payCost(
  state: GameState,
  pIdx: PlayerIndex,
  cost: number,
  catalog: CardCatalog,
  opts?: { reserveOnly?: boolean; deferAnnihilation?: boolean }
): { ok: boolean; error?: string } {
  const p = state.players[pIdx];
  if (cost <= 0) return { ok: true };

  if (opts?.reserveOnly) {
    if (p.reserve < cost) {
      return { ok: false, error: `預備區能量不足（需要 ${cost}，目前 ${p.reserve}）` };
    }
    const moveSoul = p.reserveHasSoulCore && p.reserve === cost;
    p.reserve -= cost;
    p.trashCores += cost;
    if (moveSoul) {
      p.reserveHasSoulCore = false;
      p.trashHasSoulCore = true;
    }
    return { ok: true };
  }

  const totalAvail = getTotalPayableCores(p);
  if (totalAvail < cost) {
    return { ok: false, error: `可用能量不足（需要支付 ${cost}，目前可用 ${totalAvail}）` };
  }

  let rem = cost;
  // 1. 優先從預備區支付
  if (p.reserve > 0) {
    const take = Math.min(rem, p.reserve);
    const takeSoul = p.reserveHasSoulCore && take === p.reserve;
    p.reserve -= take;
    p.trashCores += take;
    if (takeSoul) {
      p.reserveHasSoulCore = false;
      p.trashHasSoulCore = true;
    }
    rem -= take;
  }

  // 2. 接著從核心卡上支付
  if (rem > 0) {
    for (const n of p.nexuses) {
      if (rem <= 0) break;
      if (n.cores <= 0) continue;
      const take = Math.min(rem, n.cores);
      const takeSoul = n.hasSoulCore && take === n.cores;
      n.cores -= take;
      p.trashCores += take;
      if (takeSoul) {
        n.hasSoulCore = false;
        p.trashHasSoulCore = true;
      }
      rem -= take;
    }
  }

  // 3. 接著從靈魂卡的多餘能量支付
  if (rem > 0) {
    for (const u of p.field) {
      if (rem <= 0) break;
      const lv1 = catalog[u.cardId]?.levels[0]?.core ?? 1;
      const spare = Math.max(0, u.cores - lv1);
      if (spare <= 0) continue;
      const take = Math.min(rem, spare);
      u.cores -= take;
      p.trashCores += take;
      rem -= take;
    }
  }

  // 4. 最後才從 Lv1 靈魂卡支付（將導致該靈魂卡於結算後消滅）
  if (rem > 0) {
    for (const u of p.field) {
      if (rem <= 0) break;
      if (u.cores <= 0) continue;
      const take = Math.min(rem, u.cores);
      const takeSoul = u.hasSoulCore && take === u.cores;
      u.cores -= take;
      p.trashCores += take;
      if (takeSoul) {
        u.hasSoulCore = false;
        p.trashHasSoulCore = true;
      }
      rem -= take;
    }
  }

  if (!opts?.deferAnnihilation) {
    checkAnnihilation(state, pIdx, catalog);
  }
  return { ok: true };
}

/**
 * 檢查場地上是否有能量低於 Lv1 需求的靈魂卡／靈魂狀態合體卡（消滅判定）
 */
function checkAnnihilation(
  state: GameState,
  pIdx: PlayerIndex,
  catalog: CardCatalog
): void {
  const p = state.players[pIdx];
  const survivors: FieldUnit[] = [];
  for (const u of p.field) {
    const lv = getUnitLevel(u, catalog);
    if (lv <= 0) {
      if (u.cores > 0) {
        p.reserve += u.cores;
        if (u.hasSoulCore) {
          p.reserveHasSoulCore = true;
        }
      }
      p.trash.unshift({ uid: u.uid, cardId: u.cardId });
      if (u.brave) {
        p.trash.unshift({ uid: u.brave.uid, cardId: u.brave.cardId });
      }
      addLog(
        state,
        pIdx,
        `「${catalog[u.cardId]?.name ?? u.cardId}」因能量不足消滅，移至廢棄區。`,
        'system'
      );
      if (state.battle.attackerUid === u.uid) state.battle.attackerUid = null;
      if (state.battle.blockerUid === u.uid) state.battle.blockerUid = null;
    } else {
      survivors.push(u);
    }
  }
  p.field = survivors;
}

function makeEffectCtx(
  state: GameState,
  catalog: CardCatalog,
  playerIndex: PlayerIndex,
  sourceCard: CardData,
  extra?: Partial<EffectContext>
): EffectContext {
  return {
    state,
    catalog,
    playerIndex,
    sourceCard,
    log: (text, kind = 'effect') => addLog(state, playerIndex, text, kind),
    drawCards: (pIdx, n) => drawCards(state, pIdx, n),
    millCards: (pIdx, n) => millCards(state, pIdx, n),
    destroyUnit: (ownerIdx, uid, reason, byBattleBp) =>
      destroyUnit(state, ownerIdx, uid, reason, catalog, byBattleBp),
    destroyNexus: (ownerIdx, uid, reason) =>
      destroyNexus(state, ownerIdx, uid, reason, catalog),
    bounceUnit: (ownerIdx, uid, dest) =>
      bounceUnit(state, ownerIdx, uid, catalog, dest),
    checkAnnihilation: (pIdx) => checkAnnihilation(state, pIdx, catalog),
    checkWinner: () => checkWinner(state),
    ...extra,
  };
}

function destroyNexus(
  state: GameState,
  ownerIdx: PlayerIndex,
  uid: string,
  reason: string,
  catalog: CardCatalog
): void {
  const p = state.players[ownerIdx];
  const idx = p.nexuses.findIndex((n) => n.uid === uid);
  if (idx === -1) return;
  const [nex] = p.nexuses.splice(idx, 1);
  if (nex.cores > 0) {
    p.reserve += nex.cores;
    if (nex.hasSoulCore) p.reserveHasSoulCore = true;
  }
  p.trash.unshift({ uid: nex.uid, cardId: nex.cardId });
  addLog(
    state,
    ownerIdx,
    `核心卡「${catalog[nex.cardId]?.name ?? nex.cardId}」被破壞（${reason}），能量返回預備區。`,
    'effect'
  );
}

function tryTriggerUndying(
  state: GameState,
  ownerIdx: PlayerIndex,
  destroyedCost: number,
  catalog: CardCatalog
): void {
  if (state.phase !== 'attack') return;
  const p = state.players[ownerIdx];
  for (let i = 0; i < p.trash.length; i++) {
    const inst = p.trash[i];
    const card = catalog[inst.cardId];
    if (!card || card.category !== 'spirit') continue;
    const triggerCosts = getUndyingTriggerCosts(card);
    if (!triggerCosts.includes(destroyedCost)) continue;

    const actualCost = calculateActualCost(card, p, catalog);
    const lv1 = card.levels[0]?.core ?? 1;
    if (p.reserve >= actualCost + lv1) {
      const payRes = payCost(state, ownerIdx, actualCost, catalog, {
        reserveOnly: true,
        deferAnnihilation: true,
      });
      if (!payRes.ok) continue;
      p.trash.splice(i, 1);
      const placed = takeCoresForPlacement(state, ownerIdx, lv1, false, catalog);
      const summoned: FieldUnit = {
        uid: inst.uid,
        cardId: inst.cardId,
        owner: ownerIdx,
        cores: placed.cores,
        hasSoulCore: placed.hasSoulCore,
        exhausted: false,
        brave: null,
        tempBpTurn: 0,
        tempBpBattle: 0,
        tempSymbolsTurn: 0,
        tempKeywordsTurn: [],
        assaultUsedThisTurn: 0,
        cannotBeBlockedBattle: false,
      };
      p.field.push(summoned);
      addLog(
        state,
        ownerIdx,
        `【不死】觸發！「${card.name}」從廢棄區支付費用 ${actualCost} 復活召喚！`,
        'effect'
      );
      triggerOnSummonEffects(
        makeEffectCtx(state, catalog, ownerIdx, card, { sourceUnit: summoned })
      );
      break; // 每次破壞觸發 1 體避免耗乾預備區
    }
  }
}

function destroyUnit(
  state: GameState,
  ownerIdx: PlayerIndex,
  uid: string,
  reason: string,
  catalog: CardCatalog,
  _byBattleBp = false
): void {
  const p = state.players[ownerIdx];
  const oppIdx: PlayerIndex = ownerIdx === 0 ? 1 : 0;
  const idx = p.field.findIndex((u) => u.uid === uid);
  if (idx === -1) return;
  const [unit] = p.field.splice(idx, 1);
  const card = catalog[unit.cardId];
  const destroyedCost = getUnitCost(unit, catalog);

  // 先觸發破壞時效果（Eternal Ver.17.0 P.32）
  if (card) {
    triggerOnDestructionEffects(
      makeEffectCtx(state, catalog, ownerIdx, card, { sourceUnit: unit })
    );
  }

  // 能量返回預備區
  if (unit.cores > 0) {
    p.reserve += unit.cores;
    if (unit.hasSoulCore) {
      p.reserveHasSoulCore = true;
    }
  }
  p.trash.unshift({ uid: unit.uid, cardId: unit.cardId });

  const wasAttacker = state.battle.attackerUid === unit.uid;
  const wasBlocker = state.battle.blockerUid === unit.uid;
  if (wasAttacker) state.battle.attackerUid = null;
  if (wasBlocker) state.battle.blockerUid = null;

  addLog(
    state,
    ownerIdx,
    `「${card?.name ?? unit.cardId}」被破壞（${reason}），能量返回預備區。`,
    'battle'
  );

  // 觸發對手的「相手のスピリットを破壊したとき」連動效果（如 BS10-081 灼熱之谷抽 1 張！）
  triggerOnOpponentSpiritDestroyed(state, oppIdx, catalog, (pi, c, u) =>
    makeEffectCtx(state, catalog, pi, c, { sourceUnit: u })
  );

  // 觸發己方廢棄區的【不死：コストX】復活召喚！
  tryTriggerUndying(state, ownerIdx, destroyedCost, catalog);

  // 合體靈魂卡離開場地規則（Eternal Ver.17.0 P.37-38）
  if (unit.brave) {
    const bCard = catalog[unit.brave.cardId];
    const lv1Core = bCard?.levels[0]?.core ?? 1;
    if (p.isAI || p.reserve < lv1Core) {
      if (p.isAI && p.reserve >= lv1Core) {
        const takeSoul = p.reserveHasSoulCore && p.reserve === lv1Core;
        p.reserve -= lv1Core;
        if (takeSoul) p.reserveHasSoulCore = false;
        const newUnit: FieldUnit = {
          uid: unit.brave.uid,
          cardId: unit.brave.cardId,
          owner: ownerIdx,
          cores: lv1Core,
          hasSoulCore: takeSoul,
          exhausted: unit.exhausted,
          brave: null,
          tempBpTurn: 0,
          tempBpBattle: 0,
          tempSymbolsTurn: 0,
          tempKeywordsTurn: [],
          assaultUsedThisTurn: 0,
          cannotBeBlockedBattle: false,
        };
        p.field.push(newUnit);
        if (wasAttacker) state.battle.attackerUid = newUnit.uid;
        if (wasBlocker) state.battle.blockerUid = newUnit.uid;
        addLog(
          state,
          ownerIdx,
          `合體卡「${bCard?.name}」以靈魂狀態留在場上（放置 ${lv1Core} 個能量）。`,
          'battle'
        );
      } else {
        p.trash.unshift({ uid: unit.brave.uid, cardId: unit.brave.cardId });
        addLog(
          state,
          ownerIdx,
          `合體卡「${bCard?.name}」隨合體對象一同進入廢棄區。`,
          'battle'
        );
      }
    } else {
      state.battle.pendingBraveLeave = {
        playerIndex: ownerIdx,
        brave: unit.brave,
        reason,
        wasAttacker,
        wasBlocker,
        originalExhausted: unit.exhausted,
      };
      state.battle.subStep = 'brave_leave_choice';
      addLog(
        state,
        ownerIdx,
        `請選擇是否將合體卡「${bCard?.name}」以靈魂狀態留在場上（需放置至少 ${lv1Core} 個能量）。`,
        'system'
      );
    }
  }
}

function bounceUnit(
  state: GameState,
  ownerIdx: PlayerIndex,
  uid: string,
  catalog: CardCatalog,
  dest: 'hand' | 'deck_top' | 'deck_bottom' = 'hand'
): void {
  const p = state.players[ownerIdx];
  const idx = p.field.findIndex((u) => u.uid === uid);
  if (idx === -1) return;
  const [unit] = p.field.splice(idx, 1);
  if (unit.cores > 0) {
    p.reserve += unit.cores;
    if (unit.hasSoulCore) p.reserveHasSoulCore = true;
  }
  const inst: CardInstance = { uid: unit.uid, cardId: unit.cardId };
  const pushDest = (ci: CardInstance) => {
    if (dest === 'deck_bottom') p.deck.push(ci);
    else if (dest === 'deck_top') p.deck.unshift(ci);
    else p.hand.push(ci);
  };
  pushDest(inst);
  if (unit.brave) {
    pushDest({ uid: unit.brave.uid, cardId: unit.brave.cardId });
  }
  if (state.battle.attackerUid === unit.uid) state.battle.attackerUid = null;
  if (state.battle.blockerUid === unit.uid) state.battle.blockerUid = null;

  const destLabel = dest === 'deck_bottom' ? '牌組底' : dest === 'deck_top' ? '牌組頂' : '手牌';
  addLog(
    state,
    ownerIdx,
    `「${catalog[unit.cardId]?.name ?? unit.cardId}」返回${destLabel}！`,
    'effect'
  );
}

function resolveBattle(state: GameState, catalog: CardCatalog): void {
  const atkIdx = state.activePlayer;
  const defIdx: PlayerIndex = atkIdx === 0 ? 1 : 0;
  const atkPlayer = state.players[atkIdx];
  const defPlayer = state.players[defIdx];

  const attacker = state.battle.attackerUid
    ? atkPlayer.field.find((u) => u.uid === state.battle.attackerUid)
    : undefined;
  const blocker = state.battle.blockerUid
    ? defPlayer.field.find((u) => u.uid === state.battle.blockerUid)
    : undefined;

  if (!state.battle.blockerUid) {
    if (attacker && !state.battle.preventLifeDamage) {
      const dmg = getUnitSymbols(attacker, catalog);
      const actualDmg = Math.min(defPlayer.life, dmg);
      if (actualDmg > 0) {
        const moveSoul = defPlayer.lifeHasSoulCore && actualDmg === defPlayer.life;
        defPlayer.life -= actualDmg;
        defPlayer.reserve += actualDmg;
        if (moveSoul) {
          defPlayer.lifeHasSoulCore = false;
          defPlayer.reserveHasSoulCore = true;
        }
        addLog(
          state,
          atkIdx,
          `【戰鬥結算】未被阻擋！「${catalog[attacker.cardId]?.name}」造成 ${actualDmg} 點生命值傷害（${defPlayer.name} 生命值：${defPlayer.life}）！`,
          'battle'
        );

        if (hasHolyLife(attacker, catalog, atkPlayer)) {
          atkPlayer.life += 1;
          addLog(
            state,
            atkIdx,
            `【聖命】「${catalog[attacker.cardId]?.name}」發動聖命！從空間將 1 個能量置於生命值（生命值：${atkPlayer.life}）！`,
            'effect'
          );
        }
      }
    } else if (state.battle.preventLifeDamage) {
      addLog(state, defIdx, `【戰鬥結算】因防禦效果，生命值未減少！`, 'battle');
    }
  } else if (attacker && blocker) {
    const atkBp = unitBpNow(state, attacker, catalog);
    const blkBp = unitBpNow(state, blocker, catalog);
    const atkName = catalog[attacker.cardId]?.name ?? attacker.cardId;
    const blkName = catalog[blocker.cardId]?.name ?? blocker.cardId;

    addLog(
      state,
      null,
      `【BP 比較】攻擊方「${atkName}」(BP ${atkBp}) VS 阻擋方「${blkName}」(BP ${blkBp})！`,
      'battle'
    );

    if (atkBp > blkBp) {
      destroyUnit(state, defIdx, blocker.uid, 'BP比較落敗', catalog, true);
      const atkCard = catalog[attacker.cardId];
      if (atkCard && atkPlayer.field.some((u) => u.uid === attacker.uid)) {
        triggerOnBattleWinDestroy(
          attacker,
          makeEffectCtx(state, catalog, atkIdx, atkCard, { sourceUnit: attacker })
        );
      }
    } else if (blkBp > atkBp) {
      destroyUnit(state, atkIdx, attacker.uid, 'BP比較落敗', catalog, true);
      if (state.battle.curseActive) {
        destroyUnit(state, defIdx, blocker.uid, '【呪擊】效果', catalog);
      }
    } else {
      destroyUnit(state, atkIdx, attacker.uid, 'BP相同同歸於盡', catalog, true);
      destroyUnit(state, defIdx, blocker.uid, 'BP相同同歸於盡', catalog, true);
    }
  } else {
    addLog(state, null, `【戰鬥結算】阻擋已成立，但參戰靈魂已離場，防禦方生命值不受傷害。`, 'battle');
  }

  if (checkWinner(state)) return;

  if (state.battle.subStep === 'brave_leave_choice') {
    return;
  }

  finishBattle(state, catalog);
}

function finishBattle(state: GameState, catalog: CardCatalog): void {
  // 【光芒】（黃屬性）：戰鬥結束時，將攻擊方本次戰鬥使用的魔法卡全數從廢棄區返回手牌！
  if (state.battle.radianceActive && state.battle.usedMagicsThisBattle.length > 0) {
    const atkIdx = state.activePlayer;
    const atkPlayer = state.players[atkIdx];
    const recovered: string[] = [];
    for (const used of state.battle.usedMagicsThisBattle) {
      if (used.playerIndex !== atkIdx) continue;
      const tIdx = atkPlayer.trash.findIndex((c) => c.uid === used.uid);
      if (tIdx !== -1) {
        const [inst] = atkPlayer.trash.splice(tIdx, 1);
        atkPlayer.hand.push(inst);
        recovered.push(catalog[inst.cardId]?.name ?? inst.cardId);
      }
    }
    if (recovered.length > 0) {
      addLog(
        state,
        atkIdx,
        `【光芒】發動！將本次戰鬥使用的魔法卡「${recovered.join('、')}」返回手牌！`,
        'effect'
      );
    }
  }

  for (const player of state.players) {
    for (const u of player.field) {
      u.tempBpBattle = 0;
      u.cannotBeBlockedBattle = false;
    }
  }
  const shouldEndAttackStep = state.battle.endAttackStepPending;
  state.battle = createEmptyBattle();
  addLog(state, null, `【戰鬥結束】可繼續宣告下一次攻擊，或結束攻擊階段。`, 'battle');

  if (shouldEndAttackStep) {
    addLog(state, state.activePlayer, `因卡牌效果強制結束攻擊階段！`, 'system');
    endTurn(state, catalog);
  }
}

export interface ActionResult {
  ok: boolean;
  error?: string;
}

/**
 * 權威規則引擎主入口：對 GameState 驗證並執行指定玩家的 GameAction
 */
export function applyGameAction(
  state: GameState,
  playerIndex: PlayerIndex,
  action: GameAction,
  catalog: CardCatalog
): ActionResult {
  if (state.winner !== null) {
    return { ok: false, error: '對戰已經結束' };
  }

  if (action.type === 'SURRENDER') {
    const opp: PlayerIndex = playerIndex === 0 ? 1 : 0;
    state.winner = opp;
    state.winReason = `${state.players[playerIndex].name} 選擇投降。`;
    addLog(state, playerIndex, `${state.players[playerIndex].name} 投降，${state.players[opp].name} 獲勝！`, 'system');
    return { ok: true };
  }

  if (action.type === 'MANUAL_ADJUST') {
    return applyManualAdjust(state, playerIndex, action, catalog);
  }

  if (state.phase === 'mulligan') {
    if (action.type !== 'MULLIGAN') {
      return { ok: false, error: '目前為起始調度階段，請先決定是否重抽手牌' };
    }
    const p = state.players[playerIndex];
    if (p.mulliganDone) {
      return { ok: false, error: '您已完成起始調度，等待對手決定中' };
    }
    p.mulliganDone = true;
    if (!action.keep) {
      p.deck.push(...p.hand);
      p.hand = [];
      p.deck = shuffle(p.deck);
      drawCards(state, playerIndex, 4);
      addLog(state, playerIndex, `${p.name} 執行調度，將手牌洗回牌組並重新抽取 4 張牌。`, 'action');
    } else {
      addLog(state, playerIndex, `${p.name} 保留起始手牌。`, 'action');
    }
    if (state.players[0].mulliganDone && state.players[1].mulliganDone) {
      beginTurn(state, catalog);
    }
    return { ok: true };
  }

  if (state.battle.subStep === 'brave_leave_choice' && state.battle.pendingBraveLeave) {
    const pending = state.battle.pendingBraveLeave;
    if (action.type !== 'RESOLVE_BRAVE_LEAVE' || playerIndex !== pending.playerIndex) {
      return { ok: false, error: '目前正等待決定合體卡是否留在場上' };
    }
    const p = state.players[pending.playerIndex];
    const bCard = catalog[pending.brave.cardId];
    const lv1Core = bCard?.levels[0]?.core ?? 1;

    if (action.keepOnField) {
      const cores = Math.max(lv1Core, action.coresFromReserve);
      if (p.reserve < cores) {
        return { ok: false, error: `預備區能量不足（至少需要 ${lv1Core} 個）` };
      }
      const moveSoul = p.reserveHasSoulCore && p.reserve === cores;
      p.reserve -= cores;
      if (moveSoul) p.reserveHasSoulCore = false;
      p.field.push({
        uid: pending.brave.uid,
        cardId: pending.brave.cardId,
        owner: pending.playerIndex,
        cores,
        hasSoulCore: moveSoul,
        exhausted: pending.originalExhausted,
        brave: null,
        tempBpTurn: 0,
        tempBpBattle: 0,
        tempSymbolsTurn: 0,
        tempKeywordsTurn: [],
        assaultUsedThisTurn: 0,
        cannotBeBlockedBattle: false,
      });
      addLog(
        state,
        pending.playerIndex,
        `合體卡「${bCard?.name}」放置 ${cores} 個能量以靈魂狀態留在場上！`,
        'battle'
      );
    } else {
      p.trash.unshift({ uid: pending.brave.uid, cardId: pending.brave.cardId });
      addLog(
        state,
        pending.playerIndex,
        `合體卡「${bCard?.name}」隨合體對象移至廢棄區。`,
        'battle'
      );
    }
    state.battle.pendingBraveLeave = null;
    finishBattle(state, catalog);
    return { ok: true };
  }

  // 靈動時機
  if (
    state.phase === 'attack' &&
    (state.battle.subStep === 'flash1' || state.battle.subStep === 'flash2')
  ) {
    if (playerIndex !== state.battle.flashTurn) {
      return { ok: false, error: '目前為對手的靈動優先權' };
    }

    if (action.type === 'FLASH_PASS') {
      state.battle.flashConsecutivePasses += 1;
      addLog(state, playerIndex, `${state.players[playerIndex].name} 跳過靈動時機。`, 'battle');
      if (state.battle.flashConsecutivePasses >= 2) {
        if (state.battle.subStep === 'flash1') {
          state.battle.subStep = 'block';
          addLog(state, null, `靈動時機（第1次）結束，進入【宣告阻擋】步驟！`, 'battle');
        } else {
          resolveBattle(state, catalog);
        }
      } else {
        state.battle.flashTurn = playerIndex === 0 ? 1 : 0;
      }
      return { ok: true };
    }

    if (action.type === 'PLAY_MAGIC' && action.timing === 'flash') {
      if (state.battle.defenderMagicLocked && playerIndex !== state.activePlayer) {
        return { ok: false, error: '對手效果封鎖中：本次戰鬥期間防禦方無法使用魔法卡！' };
      }
      const res = handlePlayMagic(state, playerIndex, action, catalog);
      if (res.ok) {
        state.battle.flashConsecutivePasses = 0;
        state.battle.flashTurn = playerIndex === 0 ? 1 : 0;
      }
      return res;
    }

    if (action.type === 'FLASH_AWAKEN') {
      const res = handleFlashAwaken(state, playerIndex, action, catalog);
      if (res.ok) {
        state.battle.flashConsecutivePasses = 0;
        state.battle.flashTurn = playerIndex === 0 ? 1 : 0;
      }
      return res;
    }

    if (action.type === 'FLASH_SWIFT_SUMMON') {
      const res = handleFlashSwiftSummon(state, playerIndex, action, catalog);
      if (res.ok) {
        state.battle.flashConsecutivePasses = 0;
        state.battle.flashTurn = playerIndex === 0 ? 1 : 0;
      }
      return res;
    }

    return { ok: false, error: '靈動時機僅能使用靈動魔法、【覺醒／超覺醒】、【神速】或選擇跳過' };
  }

  // 宣告阻擋步驟
  if (state.phase === 'attack' && state.battle.subStep === 'block') {
    const defIdx: PlayerIndex = state.activePlayer === 0 ? 1 : 0;
    if (playerIndex !== defIdx || action.type !== 'DECLARE_BLOCK') {
      return { ok: false, error: '目前正等待防禦方宣告阻擋' };
    }
    const def = state.players[defIdx];
    const atkUnit = state.players[state.activePlayer].field.find(
      (u) => u.uid === state.battle.attackerUid
    );

    const legalBlockers = def.field.filter(
      (u) =>
        !u.exhausted &&
        !unitCannotBlock(u, catalog) &&
        (state.battle.unblockableMaxBp === null ||
          unitBpNow(state, u, catalog) > state.battle.unblockableMaxBp)
    );

    if (action.blockerUid === null) {
      if (state.battle.clashActive && legalBlockers.length > 0 && !atkUnit?.cannotBeBlockedBattle) {
        return { ok: false, error: '對手發動【激突】！您場上有可阻擋的回復狀態靈魂卡，必須選擇 1 體進行阻擋！' };
      }
      state.battle.blockerUid = null;
      addLog(state, defIdx, `${def.name} 選擇不阻擋。`, 'battle');
      resolveBattle(state, catalog);
      return { ok: true };
    }

    if (atkUnit?.cannotBeBlockedBattle) {
      return { ok: false, error: '該攻擊靈魂卡本次戰鬥無法被阻擋' };
    }
    const blocker = def.field.find((u) => u.uid === action.blockerUid);
    if (!blocker || blocker.exhausted) {
      return { ok: false, error: '請選擇回復狀態的己方靈魂卡進行阻擋' };
    }
    if (unitCannotBlock(blocker, catalog)) {
      return { ok: false, error: '該靈魂卡持有「無法阻擋」限制' };
    }
    if (
      state.battle.unblockableMaxBp !== null &&
      unitBpNow(state, blocker, catalog) <= state.battle.unblockableMaxBp
    ) {
      return {
        ok: false,
        error: `對手攻擊無法被 BP ${state.battle.unblockableMaxBp} 以下的靈魂卡阻擋`,
      };
    }

    blocker.exhausted = true;
    state.battle.blockerUid = blocker.uid;
    addLog(
      state,
      defIdx,
      `${def.name} 以「${catalog[blocker.cardId]?.name}」宣告阻擋！`,
      'battle'
    );

    const bCard = catalog[blocker.cardId];
    if (bCard) {
      triggerOnBlockEffects(
        makeEffectCtx(state, catalog, defIdx, bCard, { sourceUnit: blocker })
      );
    }

    state.battle.subStep = 'flash2';
    state.battle.flashTurn = defIdx;
    state.battle.flashConsecutivePasses = 0;
    addLog(state, null, `進入【靈動時機（第2次）】，由防禦方優先行動。`, 'battle');
    return { ok: true };
  }

  if (playerIndex !== state.activePlayer) {
    return { ok: false, error: '目前並非您的回合' };
  }

  if (state.phase === 'main') {
    switch (action.type) {
      case 'NEXT_PHASE': {
        if (state.turnNumber === 1) {
          addLog(state, playerIndex, `第 1 回合特例：跳過攻擊階段，直接結束回合。`, 'system');
          endTurn(state, catalog);
        } else {
          state.phase = 'attack';
          state.battle = createEmptyBattle();
          addLog(state, playerIndex, `進入【攻擊階段】！請選擇回復狀態的靈魂卡宣告攻擊，或結束回合。`, 'system');
        }
        return { ok: true };
      }
      case 'SUMMON_SPIRIT':
        return handleSummonSpiritOrBrave(state, playerIndex, action, catalog);
      case 'DEPLOY_NEXUS':
        return handleDeployNexus(state, playerIndex, action, catalog);
      case 'PLAY_MAGIC':
        return handlePlayMagic(state, playerIndex, action, catalog);
      case 'MOVE_CORE':
        return handleMoveCore(state, playerIndex, action, catalog);
      case 'BRAVE_ATTACH':
        return handleBraveAttach(state, playerIndex, action, catalog);
      case 'BRAVE_SEPARATE':
        return handleBraveSeparate(state, playerIndex, action, catalog);
      case 'BRAVE_SWAP':
        return handleBraveSwap(state, playerIndex, action, catalog);
      default:
        return { ok: false, error: '主要階段無法執行此動作' };
    }
  }

  if (state.phase === 'attack' && state.battle.subStep === 'idle') {
    if (action.type === 'END_ATTACK_STEP' || action.type === 'NEXT_PHASE') {
      endTurn(state, catalog);
      return { ok: true };
    }
    if (action.type === 'DECLARE_ATTACK') {
      const p = state.players[playerIndex];
      const unit = p.field.find((u) => u.uid === action.attackerUid);
      if (!unit) return { ok: false, error: '找不到攻擊靈魂卡' };
      if (unit.exhausted) return { ok: false, error: '疲勞狀態的靈魂卡無法攻擊' };

      unit.exhausted = true;
      const defIdx: PlayerIndex = playerIndex === 0 ? 1 : 0;
      state.battle = {
        ...createEmptyBattle(),
        subStep: 'flash1',
        attackerUid: unit.uid,
        flashTurn: defIdx,
      };

      const card = catalog[unit.cardId];
      addLog(
        state,
        playerIndex,
        `${p.name} 以「${card?.name ?? unit.cardId}」(BP ${unitBpNow(state, unit, catalog)}, 標誌 ${getUnitSymbols(unit, catalog)}) 宣告攻擊！`,
        'battle'
      );

      if (card) {
        triggerOnAttackEffects(
          makeEffectCtx(state, catalog, playerIndex, card, { sourceUnit: unit }),
          action.useAssaultNexusUid
        );
      }

      if (!checkWinner(state)) {
        addLog(state, null, `進入【靈動時機（第1次）】，由防禦方優先行動。`, 'battle');
      }
      return { ok: true };
    }
  }

  return { ok: false, error: '目前階段無法執行此動作' };
}

function handleSummonSpiritOrBrave(
  state: GameState,
  pIdx: PlayerIndex,
  action: Extract<GameAction, { type: 'SUMMON_SPIRIT' }>,
  catalog: CardCatalog
): ActionResult {
  const p = state.players[pIdx];
  const hIdx = p.hand.findIndex((c) => c.uid === action.handUid);
  if (hIdx === -1) return { ok: false, error: '手牌中找不到該卡牌' };

  const inst = p.hand[hIdx];
  const card = catalog[inst.cardId];
  if (!card || (card.category !== 'spirit' && card.category !== 'brave')) {
    return { ok: false, error: '此卡並非靈魂卡或合體卡' };
  }

  // 先依據目前場地標誌精確計算減輕後費用（Eternal Ver.17.0 P.25-26）
  const actualCost = calculateActualCost(card, p, catalog);
  const reducedBy = card.cost - actualCost;

  const directBraveTarget =
    card.category === 'brave' && action.targetUnitUid
      ? p.field.find((u) => u.uid === action.targetUnitUid)
      : undefined;

  if (card.category === 'brave' && action.targetUnitUid) {
    if (!directBraveTarget) return { ok: false, error: '找不到指定的合體對象靈魂卡' };
    const chk = canBraveCombine(card, directBraveTarget, catalog);
    if (!chk.ok) return { ok: false, error: chk.reason };
  }

  const minLv1Core = directBraveTarget ? 0 : card.levels[0]?.core ?? 1;
  const initCores = directBraveTarget ? 0 : Math.max(minLv1Core, action.initialCores);
  const totalNeeded = actualCost + initCores;
  if (getTotalPayableCores(p) < totalNeeded) {
    return {
      ok: false,
      error: `能量不足！原費 ${card.cost} 減輕 ${reducedBy} → 實付 ${actualCost} ＋ 維持能量 ${initCores}（共需 ${totalNeeded}，目前可用 ${getTotalPayableCores(p)}）`,
    };
  }

  // 支付費用（延後消滅檢查，符合待機狀態規則）
  const payRes = payCost(state, pIdx, actualCost, catalog, { deferAnnihilation: true });
  if (!payRes.ok) return payRes;

  p.hand.splice(hIdx, 1);

  if (directBraveTarget) {
    directBraveTarget.brave = { uid: inst.uid, cardId: inst.cardId };
    checkAnnihilation(state, pIdx, catalog);
    addLog(
      state,
      pIdx,
      `${p.name} 支付費用 ${actualCost}${reducedBy > 0 ? `（減輕 ${reducedBy}）` : ''}，直接合體召喚「${card.name}」至「${catalog[directBraveTarget.cardId]?.name}」！`,
      'action'
    );
    triggerOnSummonEffects(
      makeEffectCtx(state, catalog, pIdx, card, { sourceUnit: directBraveTarget })
    );
    checkWinner(state);
    return { ok: true };
  }

  // 放置維持能量（現已修正為可從預備區、核心卡、多餘能量、甚至 Lv1 靈魂卡安全取得！）
  const placed = takeCoresForPlacement(state, pIdx, initCores, Boolean(action.useSoulCore), catalog);
  const newUnit: FieldUnit = {
    uid: inst.uid,
    cardId: inst.cardId,
    owner: pIdx,
    cores: placed.cores,
    hasSoulCore: placed.hasSoulCore,
    exhausted: false,
    brave: null,
    tempBpTurn: 0,
    tempBpBattle: 0,
    tempSymbolsTurn: 0,
    tempKeywordsTurn: [],
    assaultUsedThisTurn: 0,
    cannotBeBlockedBattle: false,
  };
  p.field.push(newUnit);
  checkAnnihilation(state, pIdx, catalog);

  addLog(
    state,
    pIdx,
    `${p.name} 支付費用 ${actualCost}${reducedBy > 0 ? `（減輕 ${reducedBy}）` : ''}，召喚「${card.name}」（放置 ${newUnit.cores} 能量，Lv${getUnitLevel(newUnit, catalog)} / BP ${unitBpNow(state, newUnit, catalog)}）！`,
    'action'
  );

  triggerOnSummonEffects(
    makeEffectCtx(state, catalog, pIdx, card, { sourceUnit: newUnit })
  );
  checkWinner(state);
  return { ok: true };
}

/**
 * 依據官方規則（Eternal Ver.17.0 P.28）移動能量以維持新召喚或分離之靈魂卡：
 * 依序取自 預備區 → 核心卡 → 靈魂卡多餘能量 → Lv1 靈魂卡最後能量（後者將於召喚結算後消滅）。
 */
function takeCoresForPlacement(
  state: GameState,
  pIdx: PlayerIndex,
  amount: number,
  preferSoulCore: boolean,
  catalog: CardCatalog,
  excludeUnitUid?: string
): { cores: number; hasSoulCore: boolean } {
  const p = state.players[pIdx];
  let rem = amount;
  let took = 0;
  let tookSoul = false;

  if (rem > 0 && p.reserve > 0) {
    const t = Math.min(rem, p.reserve);
    const shouldTakeSoul =
      p.reserveHasSoulCore && (preferSoulCore || t === p.reserve);
    p.reserve -= t;
    if (shouldTakeSoul) {
      p.reserveHasSoulCore = false;
      tookSoul = true;
    }
    took += t;
    rem -= t;
  }

  if (rem > 0) {
    for (const n of p.nexuses) {
      if (rem <= 0) break;
      if (n.cores <= 0) continue;
      const t = Math.min(rem, n.cores);
      const shouldTakeSoul = n.hasSoulCore && (preferSoulCore || t === n.cores);
      n.cores -= t;
      if (shouldTakeSoul) {
        n.hasSoulCore = false;
        tookSoul = true;
      }
      took += t;
      rem -= t;
    }
  }

  // 優先取各靈魂卡高於 Lv1 需求的多餘能量
  if (rem > 0) {
    for (const u of p.field) {
      if (rem <= 0) break;
      if (u.uid === excludeUnitUid) continue;
      const lv1 = catalog[u.cardId]?.levels[0]?.core ?? 1;
      const spare = Math.max(0, u.cores - lv1);
      if (spare <= 0) continue;
      const t = Math.min(rem, spare);
      u.cores -= t;
      took += t;
      rem -= t;
    }
  }

  // 若仍不足，允許取走場地 Lv1 靈魂卡的能量（該靈魂卡將於之後消滅，符合官方規則！）
  if (rem > 0) {
    for (const u of p.field) {
      if (rem <= 0) break;
      if (u.uid === excludeUnitUid || u.cores <= 0) continue;
      const t = Math.min(rem, u.cores);
      const shouldTakeSoul = u.hasSoulCore && (preferSoulCore || t === u.cores);
      u.cores -= t;
      if (shouldTakeSoul) {
        u.hasSoulCore = false;
        tookSoul = true;
      }
      took += t;
      rem -= t;
    }
  }

  return { cores: took, hasSoulCore: tookSoul };
}

function handleDeployNexus(
  state: GameState,
  pIdx: PlayerIndex,
  action: Extract<GameAction, { type: 'DEPLOY_NEXUS' }>,
  catalog: CardCatalog
): ActionResult {
  const p = state.players[pIdx];
  const hIdx = p.hand.findIndex((c) => c.uid === action.handUid);
  if (hIdx === -1) return { ok: false, error: '手牌中找不到該核心卡' };
  const inst = p.hand[hIdx];
  const card = catalog[inst.cardId];
  if (!card || card.category !== 'nexus') return { ok: false, error: '此卡並非核心卡' };

  const actualCost = calculateActualCost(card, p, catalog);
  const reducedBy = card.cost - actualCost;
  const initCores = Math.max(0, action.initialCores ?? 0);
  if (getTotalPayableCores(p) < actualCost + initCores) {
    return { ok: false, error: `能量不足（原費 ${card.cost}，減輕後需支付 ${actualCost}）` };
  }

  const payRes = payCost(state, pIdx, actualCost, catalog, { deferAnnihilation: true });
  if (!payRes.ok) return payRes;

  p.hand.splice(hIdx, 1);
  const placed =
    initCores > 0
      ? takeCoresForPlacement(state, pIdx, initCores, Boolean(action.useSoulCore), catalog)
      : { cores: 0, hasSoulCore: false };

  const nex: FieldNexus = {
    uid: inst.uid,
    cardId: inst.cardId,
    owner: pIdx,
    cores: placed.cores,
    hasSoulCore: placed.hasSoulCore,
    exhausted: false,
  };
  p.nexuses.push(nex);
  checkAnnihilation(state, pIdx, catalog);

  addLog(
    state,
    pIdx,
    `${p.name} 支付費用 ${actualCost}${reducedBy > 0 ? `（減輕 ${reducedBy}）` : ''}，配置核心卡「${card.name}」！`,
    'action'
  );
  triggerOnDeployNexusEffects(makeEffectCtx(state, catalog, pIdx, card));
  checkWinner(state);
  return { ok: true };
}

function handlePlayMagic(
  state: GameState,
  pIdx: PlayerIndex,
  action: Extract<GameAction, { type: 'PLAY_MAGIC' }>,
  catalog: CardCatalog
): ActionResult {
  const p = state.players[pIdx];
  const hIdx = p.hand.findIndex((c) => c.uid === action.handUid);
  if (hIdx === -1) return { ok: false, error: '手牌中找不到該魔法卡' };
  const inst = p.hand[hIdx];
  const card = catalog[inst.cardId];
  if (!card || card.category !== 'magic') return { ok: false, error: '此卡並非魔法卡' };

  const timings = getMagicTimings(card);
  if (action.timing === 'flash' && !timings.hasFlash) {
    return { ok: false, error: '此魔法卡沒有靈動效果，僅能於主要階段使用' };
  }

  const actualCost = calculateActualCost(card, p, catalog);
  const reducedBy = card.cost - actualCost;
  const payRes = payCost(state, pIdx, actualCost, catalog);
  if (!payRes.ok) return payRes;

  p.hand.splice(hIdx, 1);
  addLog(
    state,
    pIdx,
    `${p.name} 支付費用 ${actualCost}${reducedBy > 0 ? `（減輕 ${reducedBy}）` : ''}，使用${action.timing === 'flash' ? '【靈動】' : '【主要】'}魔法卡「${card.name}」！`,
    'action'
  );

  const ran = executeMagicCard(
    action.timing,
    makeEffectCtx(state, catalog, pIdx, card, {
      targetUid: action.targetUid,
      targetOwner: action.targetOwner,
    })
  );
  if (!ran) {
    addLog(
      state,
      pIdx,
      `提示：「${card.name}」含特殊條件或未匹配目標，如需補充結算可使用右側「手動微調面板」。`,
      'system'
    );
  }

  p.trash.unshift(inst);
  if (state.phase === 'attack' && state.battle.subStep !== 'idle') {
    state.battle.usedMagicsThisBattle.push({
      playerIndex: pIdx,
      uid: inst.uid,
      cardId: inst.cardId,
    });
  }
  checkWinner(state);
  return { ok: true };
}

function handleFlashAwaken(
  state: GameState,
  pIdx: PlayerIndex,
  action: Extract<GameAction, { type: 'FLASH_AWAKEN' }>,
  catalog: CardCatalog
): ActionResult {
  const p = state.players[pIdx];
  const target = p.field.find((u) => u.uid === action.targetUnitUid);
  const source = p.field.find((u) => u.uid === action.sourceUnitUid);
  if (!target || !source || target.uid === source.uid) {
    return { ok: false, error: '請選擇不同的己方靈魂卡進行【覺醒／超覺醒】能量轉移' };
  }
  const awakenType = getAwakenType(target, catalog, p);
  if (!awakenType) {
    return { ok: false, error: '目標靈魂卡於目前 Lv 並不持有【覺醒】或【超覺醒】' };
  }
  const amount = Math.max(1, Math.min(action.amount, source.cores));
  if (source.cores < amount) return { ok: false, error: '來源靈魂卡能量不足' };

  const moveSoul =
    source.hasSoulCore && (Boolean(action.moveSoulCore) || amount === source.cores);
  source.cores -= amount;
  target.cores += amount;
  if (moveSoul) {
    source.hasSoulCore = false;
    target.hasSoulCore = true;
  }

  if (awakenType === 'super') {
    target.exhausted = false;
    addLog(
      state,
      pIdx,
      `【超覺醒】將 ${amount} 個能量移至「${catalog[target.cardId]?.name}」（BP ${unitBpNow(state, target, catalog)}），並回復自身！`,
      'effect'
    );
  } else {
    addLog(
      state,
      pIdx,
      `【覺醒】將 ${amount} 個能量移至「${catalog[target.cardId]?.name}」（BP ${unitBpNow(state, target, catalog)}）！`,
      'effect'
    );
  }

  checkAnnihilation(state, pIdx, catalog);
  return { ok: true };
}

function handleFlashSwiftSummon(
  state: GameState,
  pIdx: PlayerIndex,
  action: Extract<GameAction, { type: 'FLASH_SWIFT_SUMMON' }>,
  catalog: CardCatalog
): ActionResult {
  const p = state.players[pIdx];
  const hIdx = p.hand.findIndex((c) => c.uid === action.handUid);
  if (hIdx === -1) return { ok: false, error: '手牌中找不到該【神速】卡牌' };
  const inst = p.hand[hIdx];
  const card = catalog[inst.cardId];
  if (!card || !isSwiftCard(card)) {
    return { ok: false, error: '此卡不持有【神速】，無法於靈動時機召喚' };
  }

  const actualCost = calculateActualCost(card, p, catalog);
  const lv1Core = card.levels[0]?.core ?? 1;
  const initCores = Math.max(lv1Core, action.initialCores);
  if (p.reserve < actualCost + initCores) {
    return {
      ok: false,
      error: `【神速】需完全由預備區支付減輕後費用(${actualCost})與維持能量(${initCores})，目前預備區僅 ${p.reserve}`,
    };
  }

  const payRes = payCost(state, pIdx, actualCost, catalog, { reserveOnly: true });
  if (!payRes.ok) return payRes;

  const moveSoul =
    p.reserveHasSoulCore && (Boolean(action.useSoulCore) || initCores === p.reserve);
  p.reserve -= initCores;
  if (moveSoul) p.reserveHasSoulCore = false;

  p.hand.splice(hIdx, 1);
  const newUnit: FieldUnit = {
    uid: inst.uid,
    cardId: inst.cardId,
    owner: pIdx,
    cores: initCores,
    hasSoulCore: moveSoul,
    exhausted: false,
    brave: null,
    tempBpTurn: 0,
    tempBpBattle: 0,
    tempSymbolsTurn: 0,
    tempKeywordsTurn: [],
    assaultUsedThisTurn: 0,
    cannotBeBlockedBattle: false,
  };
  p.field.push(newUnit);
  addLog(
    state,
    pIdx,
    `【神速】${p.name} 從預備區支付 ${actualCost} 費用，靈動召喚「${card.name}」（BP ${unitBpNow(state, newUnit, catalog)}）！`,
    'effect'
  );
  triggerOnSummonEffects(
    makeEffectCtx(state, catalog, pIdx, card, { sourceUnit: newUnit })
  );
  return { ok: true };
}

function handleMoveCore(
  state: GameState,
  pIdx: PlayerIndex,
  action: Extract<GameAction, { type: 'MOVE_CORE' }>,
  catalog: CardCatalog
): ActionResult {
  const p = state.players[pIdx];
  const amount = Math.max(1, action.amount);

  const getPool = (
    loc: CoreLocation
  ): { get: () => number; set: (v: number) => void; getSoul: () => boolean; setSoul: (v: boolean) => void; label: string } | null => {
    if (loc.zone === 'reserve') {
      return {
        get: () => p.reserve,
        set: (v) => (p.reserve = v),
        getSoul: () => p.reserveHasSoulCore,
        setSoul: (v) => (p.reserveHasSoulCore = v),
        label: '預備區',
      };
    }
    if (loc.zone === 'unit') {
      const u = p.field.find((f) => f.uid === loc.uid);
      if (!u) return null;
      return {
        get: () => u.cores,
        set: (v) => (u.cores = v),
        getSoul: () => u.hasSoulCore,
        setSoul: (v) => (u.hasSoulCore = v),
        label: catalog[u.cardId]?.name ?? '靈魂卡',
      };
    }
    if (loc.zone === 'nexus') {
      const n = p.nexuses.find((f) => f.uid === loc.uid);
      if (!n) return null;
      return {
        get: () => n.cores,
        set: (v) => (n.cores = v),
        getSoul: () => n.hasSoulCore,
        setSoul: (v) => (n.hasSoulCore = v),
        label: catalog[n.cardId]?.name ?? '核心卡',
      };
    }
    return null;
  };

  const src = getPool(action.from);
  const dst = getPool(action.to);
  if (!src || !dst) return { ok: false, error: '只能於預備區與場地卡牌之間移動能量' };
  if (src.get() < amount) return { ok: false, error: '來源能量數量不足' };

  const moveSoul = src.getSoul() && (Boolean(action.moveSoulCore) || amount === src.get());
  src.set(src.get() - amount);
  dst.set(dst.get() + amount);
  if (moveSoul) {
    src.setSoul(false);
    dst.setSoul(true);
  }

  addLog(
    state,
    pIdx,
    `${p.name} 將 ${amount} 個能量${moveSoul ? '（含靈魂能量）' : ''}從「${src.label}」移至「${dst.label}」。`,
    'action'
  );
  checkAnnihilation(state, pIdx, catalog);
  return { ok: true };
}

function handleBraveAttach(
  state: GameState,
  pIdx: PlayerIndex,
  action: Extract<GameAction, { type: 'BRAVE_ATTACH' }>,
  catalog: CardCatalog
): ActionResult {
  const p = state.players[pIdx];
  const bIdx = p.field.findIndex((u) => u.uid === action.braveUnitUid);
  const target = p.field.find((u) => u.uid === action.targetUnitUid);
  if (bIdx === -1 || !target || p.field[bIdx].uid === target.uid) {
    return { ok: false, error: '請選擇場上的合體卡與目標靈魂卡' };
  }
  const braveUnit = p.field[bIdx];
  const bCard = catalog[braveUnit.cardId];
  if (!bCard) return { ok: false, error: '找不到合體卡資料' };

  const chk = canBraveCombine(bCard, target, catalog);
  if (!chk.ok) return { ok: false, error: chk.reason };

  p.field.splice(bIdx, 1);
  target.cores += braveUnit.cores;
  if (braveUnit.hasSoulCore) target.hasSoulCore = true;
  if (braveUnit.exhausted) target.exhausted = true;
  target.brave = { uid: braveUnit.uid, cardId: braveUnit.cardId };

  addLog(
    state,
    pIdx,
    `【合體】「${bCard.name}」與「${catalog[target.cardId]?.name}」完成合體（總 BP ${unitBpNow(state, target, catalog)}）！`,
    'action'
  );
  return { ok: true };
}

function handleBraveSeparate(
  state: GameState,
  pIdx: PlayerIndex,
  action: Extract<GameAction, { type: 'BRAVE_SEPARATE' }>,
  catalog: CardCatalog
): ActionResult {
  const p = state.players[pIdx];
  const unit = p.field.find((u) => u.uid === action.unitUid);
  if (!unit || !unit.brave) return { ok: false, error: '目標並非合體靈魂卡' };

  const bCard = catalog[unit.brave.cardId];
  const lv1Core = bCard?.levels[0]?.core ?? 1;
  const coresToPlace = Math.max(0, action.coresForBrave);

  const attached = unit.brave;
  unit.brave = null;

  if (coresToPlace < lv1Core) {
    p.trash.unshift({ uid: attached.uid, cardId: attached.cardId });
    addLog(
      state,
      pIdx,
      `【分離】「${bCard?.name}」未放置能量維持 Lv1，分離後移至廢棄區。`,
      'action'
    );
    return { ok: true };
  }

  if (getTotalPayableCores(p) < coresToPlace) {
    unit.brave = attached;
    return { ok: false, error: '可用能量不足以維持合體卡 Lv1' };
  }

  const placed = takeCoresForPlacement(state, pIdx, coresToPlace, false, catalog);
  p.field.push({
    uid: attached.uid,
    cardId: attached.cardId,
    owner: pIdx,
    cores: placed.cores,
    hasSoulCore: placed.hasSoulCore,
    exhausted: unit.exhausted,
    brave: null,
    tempBpTurn: 0,
    tempBpBattle: 0,
    tempSymbolsTurn: 0,
    tempKeywordsTurn: [],
    assaultUsedThisTurn: 0,
    cannotBeBlockedBattle: false,
  });
  checkAnnihilation(state, pIdx, catalog);
  addLog(
    state,
    pIdx,
    `【分離】「${bCard?.name}」從「${catalog[unit.cardId]?.name}」分離為靈魂狀態！`,
    'action'
  );
  return { ok: true };
}

function handleBraveSwap(
  state: GameState,
  pIdx: PlayerIndex,
  action: Extract<GameAction, { type: 'BRAVE_SWAP' }>,
  catalog: CardCatalog
): ActionResult {
  const p = state.players[pIdx];
  const src = p.field.find((u) => u.uid === action.sourceUnitUid);
  const dst = p.field.find((u) => u.uid === action.targetUnitUid);
  if (!src || !dst || src.uid === dst.uid || !src.brave) {
    return { ok: false, error: '找不到交換來源或目標靈魂卡' };
  }
  const srcBrave = src.brave;
  const dstBrave = dst.brave;

  src.brave = null;
  dst.brave = null;

  const chk1 = canBraveCombine(catalog[srcBrave.cardId], dst, catalog);
  if (!chk1.ok) {
    src.brave = srcBrave;
    dst.brave = dstBrave;
    return { ok: false, error: chk1.reason };
  }
  if (dstBrave) {
    const chk2 = canBraveCombine(catalog[dstBrave.cardId], src, catalog);
    if (!chk2.ok) {
      src.brave = srcBrave;
      dst.brave = dstBrave;
      return { ok: false, error: chk2.reason };
    }
  }

  dst.brave = srcBrave;
  src.brave = dstBrave;
  addLog(
    state,
    pIdx,
    `【合體交換】將「${catalog[srcBrave.cardId]?.name}」交換合體至「${catalog[dst.cardId]?.name}」！`,
    'action'
  );
  return { ok: true };
}

function applyManualAdjust(
  state: GameState,
  actor: PlayerIndex,
  action: Extract<GameAction, { type: 'MANUAL_ADJUST' }>,
  catalog: CardCatalog
): ActionResult {
  const p = state.players[action.targetPlayer];
  const actorName = state.players[actor].name;
  const amt = action.amount ?? 1;

  switch (action.op) {
    case 'draw': {
      const n = drawCards(state, action.targetPlayer, Math.max(1, amt));
      addLog(state, actor, `【手動微調】${actorName} 使 ${p.name} 抽了 ${n} 張牌。`, 'manual');
      return { ok: true };
    }
    case 'mill': {
      const n = millCards(state, action.targetPlayer, Math.max(1, amt));
      addLog(state, actor, `【手動微調】${actorName} 破棄 ${p.name} 牌組上方 ${n} 張牌。`, 'manual');
      return { ok: true };
    }
    case 'add_life': {
      p.life += Math.max(1, amt);
      addLog(state, actor, `【手動微調】${actorName} 使 ${p.name} 生命值 +${amt}（現為 ${p.life}）。`, 'manual');
      return { ok: true };
    }
    case 'sub_life': {
      const sub = Math.min(p.life, Math.max(1, amt));
      p.life -= sub;
      p.reserve += sub;
      addLog(state, actor, `【手動微調】${actorName} 使 ${p.name} 生命值 -${sub}（移至預備區，現為 ${p.life}）。`, 'manual');
      checkWinner(state);
      return { ok: true };
    }
    case 'add_reserve_core': {
      p.reserve += Math.max(1, amt);
      addLog(state, actor, `【手動微調】${actorName} 從空間增加 ${amt} 個能量至 ${p.name} 預備區。`, 'manual');
      return { ok: true };
    }
    case 'sub_reserve_core': {
      const sub = Math.min(p.reserve, Math.max(1, amt));
      p.reserve -= sub;
      addLog(state, actor, `【手動微調】${actorName} 從 ${p.name} 預備區移除 ${sub} 個能量回空間。`, 'manual');
      return { ok: true };
    }
    case 'toggle_exhaust': {
      const u = p.field.find((f) => f.uid === action.targetUid);
      if (u) {
        u.exhausted = !u.exhausted;
        addLog(
          state,
          actor,
          `【手動微調】${actorName} 將「${catalog[u.cardId]?.name}」切換為${u.exhausted ? '疲勞' : '回復'}狀態。`,
          'manual'
        );
        return { ok: true };
      }
      const n = p.nexuses.find((f) => f.uid === action.targetUid);
      if (n) {
        n.exhausted = !n.exhausted;
        addLog(
          state,
          actor,
          `【手動微調】${actorName} 將核心卡「${catalog[n.cardId]?.name}」切換為${n.exhausted ? '疲勞' : '回復'}狀態。`,
          'manual'
        );
        return { ok: true };
      }
      return { ok: false, error: '找不到目標卡牌' };
    }
    case 'destroy_unit': {
      if (!action.targetUid) return { ok: false, error: '請選擇目標靈魂卡' };
      destroyUnit(state, action.targetPlayer, action.targetUid, '手動微調破壞', catalog);
      return { ok: true };
    }
    case 'bounce_unit': {
      if (!action.targetUid) return { ok: false, error: '請選擇目標靈魂卡' };
      bounceUnit(state, action.targetPlayer, action.targetUid, catalog, 'hand');
      return { ok: true };
    }
    case 'modify_bp': {
      const u = p.field.find((f) => f.uid === action.targetUid);
      if (!u) return { ok: false, error: '請選擇目標靈魂卡' };
      u.tempBpTurn += amt;
      addLog(
        state,
        actor,
        `【手動微調】${actorName} 調整「${catalog[u.cardId]?.name}」BP ${amt >= 0 ? `+${amt}` : amt}（現為 ${unitBpNow(state, u, catalog)}）。`,
        'manual'
      );
      return { ok: true };
    }
    case 'recover_trash': {
      const idx = action.targetUid
        ? p.trash.findIndex((c) => c.uid === action.targetUid)
        : 0;
      if (idx === -1 || p.trash.length === 0) return { ok: false, error: '廢棄區沒有可回收卡牌' };
      const [cardInst] = p.trash.splice(idx, 1);
      p.hand.push(cardInst);
      addLog(
        state,
        actor,
        `【手動微調】${actorName} 將「${catalog[cardInst.cardId]?.name}」從廢棄區回收至手牌。`,
        'manual'
      );
      return { ok: true };
    }
    case 'discard_hand': {
      const idx = p.hand.findIndex((c) => c.uid === action.targetUid);
      if (idx === -1) return { ok: false, error: '手牌找不到該卡牌' };
      const [cardInst] = p.hand.splice(idx, 1);
      p.trash.unshift(cardInst);
      addLog(
        state,
        actor,
        `【手動微調】${actorName} 將手牌「${catalog[cardInst.cardId]?.name}」棄置至廢棄區。`,
        'manual'
      );
      return { ok: true };
    }
    case 'free_summon': {
      const idx = p.hand.findIndex((c) => c.uid === action.targetUid);
      if (idx === -1) return { ok: false, error: '手牌找不到該卡牌' };
      const [inst] = p.hand.splice(idx, 1);
      const card = catalog[inst.cardId];
      if (!card) return { ok: false, error: '卡牌資料不存在' };
      if (card.category === 'nexus') {
        p.nexuses.push({
          uid: inst.uid,
          cardId: inst.cardId,
          owner: action.targetPlayer,
          cores: 0,
          hasSoulCore: false,
          exhausted: false,
        });
      } else {
        const lv1 = card.levels[0]?.core ?? 1;
        const placed = takeCoresForPlacement(state, action.targetPlayer, lv1, false, catalog);
        p.field.push({
          uid: inst.uid,
          cardId: inst.cardId,
          owner: action.targetPlayer,
          cores: Math.max(lv1, placed.cores),
          hasSoulCore: placed.hasSoulCore,
          exhausted: false,
          brave: null,
          tempBpTurn: 0,
          tempBpBattle: 0,
          tempSymbolsTurn: 0,
          tempKeywordsTurn: [],
          assaultUsedThisTurn: 0,
          cannotBeBlockedBattle: false,
        });
      }
      addLog(
        state,
        actor,
        `【手動微調】${actorName} 以效果免費用登場「${card.name}」！`,
        'manual'
      );
      return { ok: true };
    }
  }
}
