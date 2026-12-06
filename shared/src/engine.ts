import {
  AttachedBrave,
  BattleState,
  BattleSubStep,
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
  PendingBraveLeave,
  PlayerIndex,
  PlayerState,
  PublicGameState,
} from './types.js';
import {
  CardCatalog,
  calculateActualCost,
  canBraveCombine,
  canServeAsAscensionTribute,
  checkFieldLifeProtection,
  checkSingleBraveCondition,
  findIceWallResponder,
  getActiveNexusClauses,
  getActiveUnitClauses,
  getAttachedBraves,
  getDesignatedAttackFilter,
  getMaxBraveCount,
  getTotalPayableCores,
  getUnitAttackRestriction,
  getUnitBP,
  getUnitColors,
  getUnitCost,
  getUnitLevel,
  getUnitSymbols,
  hasArmorAgainst,
  hasAscensionExhaustSubstitute,
  hasCoreRemovalImmunity,
  parseAscensionRequirement,
  setAttachedBraves,
  unitCannotBlock,
} from './rules.js';
import {
  EffectContext,
  canSuperAwakenFromReserve,
  executeMagicCard,
  getAwakenType,
  getMagicTimings,
  getUndyingTriggerCosts,
  hasHolyLife,
  isFlashEffectForbiddenInMainStep,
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
    forcedBlockerUid: null,
    isDesignatedAttack: false,
    flashTurn: 0,
    flashConsecutivePasses: 0,
    clashActive: false,
    curseActive: false,
    radianceActive: false,
    windstormCount: 0,
    endAttackStepPending: false,
    preventLifeDamage: false,
    lifeFloorZeroProtected: false,
    maxLifeLossThisBattle: null,
    defenderMagicLocked: false,
    unblockableMaxBp: null,
    usedMagicsThisBattle: [],
    pendingBraveLeave: null,
    pendingBraveLeaves: [],
  };
}

function unitBpNow(state: GameState, unit: FieldUnit, catalog: CardCatalog): number {
  return getUnitBP(unit, catalog, state.players[unit.owner], {
    activePlayer: state.activePlayer,
    phase: state.phase,
  });
}

function syncPendingBravePointer(state: GameState): void {
  const q = state.battle.pendingBraveLeaves ?? [];
  state.battle.pendingBraveLeaves = q;
  state.battle.pendingBraveLeave = q[0] ?? null;
}

function pushCardToZone(
  p: PlayerState,
  inst: CardInstance,
  dest: 'trash' | 'hand' | 'deck_top' | 'deck_bottom'
): void {
  if (dest === 'hand') p.hand.push(inst);
  else if (dest === 'deck_top') p.deck.unshift(inst);
  else if (dest === 'deck_bottom') p.deck.push(inst);
  else p.trash.unshift(inst);
}

/**
 * 檢查對手場上是否有「相手は、ブレイヴをスピリット状態にできない」（如 BS11-X02 暗黑諾瓦 Lv3）
 */
function isSpiritModeBraveForbidden(state: GameState, ownerIdx: PlayerIndex, catalog: CardCatalog): boolean {
  const oppIdx: PlayerIndex = ownerIdx === 0 ? 1 : 0;
  return state.players[oppIdx].field.some((u) =>
    getActiveUnitClauses(u, catalog).some(({ clause }) =>
      /相手は、ブレイヴをスピリット状態にできない/.test(clause.body)
    )
  );
}

/**
 * 檢查主要階段召喚時是否需「疲勞狀態召喚」（如 BS13-X03 白羊樹神、BS13-065 八分儀之祠）
 */
function shouldSummonExhaustedInMain(
  state: GameState,
  card: CardData,
  catalog: CardCatalog
): boolean {
  if (state.phase !== 'main') return false;
  for (const side of state.players) {
    for (const u of side.field) {
      for (const { clause } of getActiveUnitClauses(u, catalog)) {
        if (
          /お互い、系統：「遊精」を持たないスピリットカード、またはブレイヴカードを召喚するとき、疲労状態で召喚する/.test(
            clause.body
          )
        ) {
          if (
            (card.category === 'spirit' || card.category === 'brave') &&
            !card.systemsJa.includes('遊精')
          ) {
            return true;
          }
        }
      }
    }
    for (const n of side.nexuses) {
      for (const { clause } of getActiveNexusClauses(n, catalog)) {
        if (
          /お互い、系統：「遊精」\/「星魂」を持たないコスト3以下のスピリットカードを召喚するとき、疲労状態で召喚する/.test(
            clause.body
          )
        ) {
          if (
            card.category === 'spirit' &&
            card.cost <= 3 &&
            !card.systemsJa.includes('遊精') &&
            !card.systemsJa.includes('星魂')
          ) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

export interface CreateMatchInput {
  matchId: string;
  p0: { id: string; name: string; isAI: boolean; deck: DeckList };
  p1: { id: string; name: string; isAI: boolean; deck: DeckList };
  firstPlayer?: PlayerIndex;
}

/**
 * 建立對戰初始狀態（嚴格依據 Eternal Ver.17.0 官方規則 P.9-10）
 */
export function createInitialGameState(
  input: CreateMatchInput,
  _catalog?: CardCatalog
): GameState {
  let nextUid = 1;
  const expandDeck = (deck: DeckList): CardInstance[] => {
    const list: CardInstance[] = [];
    for (const entry of deck.cards) {
      for (let i = 0; i < entry.count; i++) {
        list.push({ uid: `c_${nextUid++}`, cardId: entry.cardId });
      }
    }
    return shuffle(list);
  };

  const makePlayer = (
    idx: PlayerIndex,
    info: { id: string; name: string; isAI: boolean; deck: DeckList }
  ): PlayerState => {
    const fullDeck = expandDeck(info.deck);
    const hand = fullDeck.splice(0, 4);
    return {
      index: idx,
      id: info.id,
      name: info.name,
      isAI: info.isAI,
      life: 5,
      lifeHasSoulCore: false,
      reserve: 4, // 3 normal cores + 1 Soul Core (Eternal Ver.17.0 P.9)
      reserveHasSoulCore: true,
      trashCores: 0,
      trashHasSoulCore: false,
      deck: fullDeck,
      hand,
      trash: [],
      field: [],
      nexuses: [],
      mulliganDone: false,
    };
  };

  const starter: PlayerIndex =
    input.firstPlayer !== undefined ? input.firstPlayer : Math.random() < 0.5 ? 0 : 1;

  const state: GameState = {
    matchId: input.matchId,
    turnNumber: 1,
    activePlayer: starter,
    firstPlayer: starter,
    phase: 'mulligan',
    players: [makePlayer(0, input.p0), makePlayer(1, input.p1)],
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
    `對戰開始！猜拳決定由「${state.players[starter].name}」先攻。雙方起始生命值 5、預備區 4 能量（含 1 顆靈魂能量）、起始手牌 4 張。請依先攻、後攻順序決定是否重抽手牌（最多 1 次）。`,
    'system'
  );

  return state;
}

/**
 * 將權威 GameState 遮罩為指定視角（隱藏對手手牌與雙方牌組順序）
 */
export function maskGameState(
  state: GameState,
  viewer: PlayerIndex | 'spectator'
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
    hand: viewer === p.index ? p.hand : [],
    trash: p.trash,
    field: p.field,
    nexuses: p.nexuses,
    mulliganDone: p.mulliganDone,
  });

  return {
    ...state,
    viewerIndex: viewer,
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

  // 勝利條件：開始階段時牌組為 0 張則落敗（Eternal Ver.17.0 P.6）
  if (p.deck.length === 0) {
    state.winner = oppIdx;
    state.winReason = `${p.name} 於開始階段時牌組為 0 張！`;
    addLog(state, oppIdx, `勝負已分！${state.players[oppIdx].name} 獲得勝利（對手牌組耗盡）！`, 'system');
    return;
  }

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

  // 抽牌階段（第 1 回合依 Eternal Ver.17.0 P.21 正常抽 1 張！）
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
      u.tempColorlessBattle = false;
      u.cannotAttackTurn = false;
      u.cannotBlockTurn = false;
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
 * 從預備區／場地支付費用至廢棄區
 * 嚴格遵守：
 * - 不可移除持有「無法移除能量」效果之靈魂卡上的能量（如 BS10-X01 幻羅星龍）
 * - 直接合體召喚時不可抽乾合體對象靈魂卡最後的 Lv1 維持能量（preserveLv1UnitUid）
 * - 支援【転召】排除指定祭品靈魂卡（excludeUnitUid）
 */
function payCost(
  state: GameState,
  pIdx: PlayerIndex,
  cost: number,
  catalog: CardCatalog,
  opts?: {
    reserveOnly?: boolean;
    deferAnnihilation?: boolean;
    preserveLv1UnitUid?: string;
    excludeUnitUid?: string;
  }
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

  let totalAvail = getTotalPayableCores(p, catalog, state, opts?.preserveLv1UnitUid);
  if (opts?.excludeUnitUid) {
    const ex = p.field.find((u) => u.uid === opts.excludeUnitUid);
    if (ex && !hasCoreRemovalImmunity(ex, catalog, state, { byOwner: true })) {
      totalAvail -= ex.cores;
    }
  }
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

  // 3. 接著從靈魂卡的多餘能量支付（排除無法移除能量的靈魂卡與指定排除對象）
  if (rem > 0) {
    for (const u of p.field) {
      if (rem <= 0) break;
      if (u.uid === opts?.excludeUnitUid) continue;
      if (hasCoreRemovalImmunity(u, catalog, state, { byOwner: true })) continue;
      const lv1 = catalog[u.cardId]?.levels[0]?.core ?? 1;
      const spare = Math.max(0, u.cores - lv1);
      if (spare <= 0) continue;
      const take = Math.min(rem, spare);
      u.cores -= take;
      p.trashCores += take;
      rem -= take;
    }
  }

  // 4. 最後才從 Lv1 靈魂卡支付（保護 preserveLv1UnitUid、excludeUnitUid 與無法移除能量的靈魂卡）
  if (rem > 0) {
    for (const u of p.field) {
      if (rem <= 0) break;
      if (u.cores <= 0) continue;
      if (u.uid === opts?.excludeUnitUid || u.uid === opts?.preserveLv1UnitUid) continue;
      if (hasCoreRemovalImmunity(u, catalog, state, { byOwner: true })) continue;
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
 * 處理合體靈魂卡離開場地時的合體卡留場／隨同離場邏輯（Eternal Ver.17.0 P.37-38）
 * 支援：
 * - 多張合體卡或雙方平手同歸於盡時的佇列（pendingBraveLeaves）
 * - 戰鬥中（攻擊時／Flash1／阻擋時／Flash2）離場且留場時，由該合體卡接續攻擊／阻擋並回到原戰鬥步驟！
 * - 返回手牌／牌組頂／牌組底或消滅時同樣適用合體卡留場規則！
 */
function handleBravesOnUnitLeaveField(
  state: GameState,
  ownerIdx: PlayerIndex,
  braves: AttachedBrave[],
  opts: {
    reason: string;
    wasAttacker: boolean;
    wasBlocker: boolean;
    originalExhausted: boolean;
    destination: 'trash' | 'hand' | 'deck_top' | 'deck_bottom';
    defaultResumeSubStep?: BattleSubStep | 'finish_battle' | 'none';
  },
  catalog: CardCatalog
): void {
  if (braves.length === 0) return;
  const p = state.players[ownerIdx];
  const forbidSpiritMode = isSpiritModeBraveForbidden(state, ownerIdx, catalog);

  const currentResume: BattleSubStep | 'finish_battle' | 'none' =
    opts.defaultResumeSubStep ??
    (state.phase === 'attack'
      ? state.battle.subStep === 'brave_leave_choice'
        ? state.battle.pendingBraveLeaves?.[0]?.resumeSubStep ?? 'idle'
        : state.battle.subStep
      : 'none');

  for (const b of braves) {
    const bCard = catalog[b.cardId];
    const lv1Core = bCard?.levels[0]?.core ?? 1;
    const availCores = getTotalPayableCores(p, catalog, state);

    if (forbidSpiritMode || availCores < lv1Core) {
      pushCardToZone(p, { uid: b.uid, cardId: b.cardId }, opts.destination);
      const destLabel =
        opts.destination === 'hand'
          ? '手牌'
          : opts.destination === 'deck_top'
            ? '牌組頂'
            : opts.destination === 'deck_bottom'
              ? '牌組底'
              : '廢棄區';
      addLog(
        state,
        ownerIdx,
        `合體卡「${bCard?.name ?? b.cardId}」隨合體對象一同移至${destLabel}。`,
        'battle'
      );
      continue;
    }

    if (p.isAI) {
      if (p.reserve >= lv1Core) {
        const placed = takeCoresForPlacement(state, ownerIdx, lv1Core, false, catalog);
        const newUnit: FieldUnit = {
          uid: b.uid,
          cardId: b.cardId,
          owner: ownerIdx,
          cores: placed.cores,
          hasSoulCore: placed.hasSoulCore,
          exhausted: opts.originalExhausted,
          brave: null,
          braves: [],
          tempBpTurn: 0,
          tempBpBattle: 0,
          tempSymbolsTurn: 0,
          tempKeywordsTurn: [],
          assaultUsedThisTurn: 0,
          cannotBeBlockedBattle: false,
        };
        p.field.push(newUnit);
        if (opts.wasAttacker && !state.battle.attackerUid) state.battle.attackerUid = newUnit.uid;
        if (opts.wasBlocker && !state.battle.blockerUid) state.battle.blockerUid = newUnit.uid;
        addLog(
          state,
          ownerIdx,
          `合體卡「${bCard?.name}」放置 ${placed.cores} 個能量以靈魂狀態留在場上${
            opts.wasAttacker ? '並繼續進行攻擊' : opts.wasBlocker ? '並繼續進行阻擋' : ''
          }！`,
          'battle'
        );
      } else {
        pushCardToZone(p, { uid: b.uid, cardId: b.cardId }, opts.destination);
        addLog(state, ownerIdx, `合體卡「${bCard?.name}」隨合體對象一同離場。`, 'battle');
      }
      continue;
    }

    if (!state.battle.pendingBraveLeaves) state.battle.pendingBraveLeaves = [];
    state.battle.pendingBraveLeaves.push({
      playerIndex: ownerIdx,
      brave: b,
      reason: opts.reason,
      wasAttacker: opts.wasAttacker,
      wasBlocker: opts.wasBlocker,
      originalExhausted: opts.originalExhausted,
      destination: opts.destination,
      resumeSubStep: currentResume,
    });
    syncPendingBravePointer(state);
    state.battle.subStep = 'brave_leave_choice';
    addLog(
      state,
      ownerIdx,
      `請選擇是否將合體卡「${bCard?.name}」以靈魂狀態留在場上（需放置至少 ${lv1Core} 個能量）。`,
      'system'
    );
  }
}

/**
 * 檢查場地上是否有合體條件已不再滿足的合體靈魂卡，依官方規則（Eternal Ver.17.0 P.37）自動分離
 */
function enforceBraveConditions(state: GameState, catalog: CardCatalog): void {
  for (const pIdx of [0, 1] as PlayerIndex[]) {
    const p = state.players[pIdx];
    for (const u of [...p.field]) {
      const braves = getAttachedBraves(u);
      if (braves.length === 0) continue;
      const maxAllowed = getMaxBraveCount(u, catalog);
      const valid: AttachedBrave[] = [];
      const invalid: AttachedBrave[] = [];

      for (const b of braves) {
        const bCard = catalog[b.cardId];
        if (!bCard || valid.length >= maxAllowed || !checkSingleBraveCondition(bCard, u, catalog).ok) {
          invalid.push(b);
        } else {
          valid.push(b);
        }
      }

      if (invalid.length > 0) {
        setAttachedBraves(u, valid);
        for (const b of invalid) {
          p.trash.unshift({ uid: b.uid, cardId: b.cardId });
          addLog(
            state,
            pIdx,
            `「${catalog[u.cardId]?.name}」不再滿足「${catalog[b.cardId]?.name}」的合體條件，合體卡自動分離並移至廢棄區。`,
            'system'
          );
        }
      }
    }
  }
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
  const leavingBraves: {
    braves: AttachedBrave[];
    wasAttacker: boolean;
    wasBlocker: boolean;
    exhausted: boolean;
  }[] = [];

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
      const wasAttacker = state.battle.attackerUid === u.uid;
      const wasBlocker = state.battle.blockerUid === u.uid;
      if (wasAttacker) state.battle.attackerUid = null;
      if (wasBlocker) state.battle.blockerUid = null;

      addLog(
        state,
        pIdx,
        `「${catalog[u.cardId]?.name ?? u.cardId}」因能量不足消滅，移至廢棄區。`,
        'system'
      );

      const attached = getAttachedBraves(u);
      if (attached.length > 0) {
        leavingBraves.push({
          braves: attached,
          wasAttacker,
          wasBlocker,
          exhausted: u.exhausted,
        });
      }
    } else {
      survivors.push(u);
    }
  }
  p.field = survivors;

  for (const item of leavingBraves) {
    handleBravesOnUnitLeaveField(
      state,
      pIdx,
      item.braves,
      {
        reason: '合體對象消滅',
        wasAttacker: item.wasAttacker,
        wasBlocker: item.wasBlocker,
        originalExhausted: item.exhausted,
        destination: 'trash',
      },
      catalog
    );
  }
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
    endBattleImmediate: () => {
      if (state.phase === 'attack' && state.battle.subStep !== 'idle') {
        finishBattle(state, catalog);
      }
    },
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
  // 檢查 BS09-062 Lv2：「自分の白/黄のネクサスすべては相手の…効果では破壊されない」
  const nexCard = catalog[p.nexuses[idx].cardId];
  if (
    nexCard &&
    (nexCard.colors.includes('white') || nexCard.colors.includes('yellow')) &&
    reason !== '手動微調破壞' &&
    p.field.some((ally) =>
      getActiveUnitClauses(ally, catalog).some(({ clause }) =>
        /自分の白\/黄のネクサスすべては相手の.*効果では破壊されない/.test(clause.body)
      )
    )
  ) {
    addLog(state, ownerIdx, `核心卡「${nexCard.name}」受場地保護效果影響，不會被破壞！`, 'effect');
    return;
  }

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
        braves: [],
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
      // 支援 BS09-013 ミミズクロ：「自分のスピリットが【不死】の効果で召喚されたとき、相手のスピリット上のコア1個を相手のリザーブに置く」
      const oppIdx: PlayerIndex = ownerIdx === 0 ? 1 : 0;
      for (const ally of p.field) {
        for (const { clause, sourceCard } of getActiveUnitClauses(ally, catalog)) {
          if (/自分のスピリットが【不死】の効果で召喚されたとき/.test(clause.body)) {
            const target = state.players[oppIdx].field.find(
              (u) =>
                u.cores > 0 &&
                !hasArmorAgainst(u, getUnitColors(ally, catalog), catalog, state.players[oppIdx]) &&
                !hasCoreRemovalImmunity(u, catalog, state)
            );
            if (target) {
              const takeSoul = target.hasSoulCore && target.cores === 1;
              target.cores -= 1;
              state.players[oppIdx].reserve += 1;
              if (takeSoul) {
                target.hasSoulCore = false;
                state.players[oppIdx].reserveHasSoulCore = true;
              }
              addLog(state, ownerIdx, `【效果】${sourceCard.name}：連動【不死】移除對手「${catalog[target.cardId]?.name}」1 個能量！`, 'effect');
              checkAnnihilation(state, oppIdx, catalog);
            }
          }
        }
      }
      break;
    }
  }
}

function destroyUnit(
  state: GameState,
  ownerIdx: PlayerIndex,
  uid: string,
  reason: string,
  catalog: CardCatalog,
  _byBattleBp = false,
  defaultResumeSubStep?: BattleSubStep | 'finish_battle' | 'none'
): void {
  const p = state.players[ownerIdx];
  const oppIdx: PlayerIndex = ownerIdx === 0 ? 1 : 0;
  const idx = p.field.findIndex((u) => u.uid === uid);
  if (idx === -1) return;
  const [unit] = p.field.splice(idx, 1);
  const card = catalog[unit.cardId];
  const destroyedCost = getUnitCost(unit, catalog);
  const attachedBraves = getAttachedBraves(unit);

  // 先觸發破壞時效果（Eternal Ver.17.0 P.32）
  if (card) {
    triggerOnDestructionEffects(
      makeEffectCtx(state, catalog, ownerIdx, card, { sourceUnit: unit })
    );
  }

  // 檢查對手 BS10-X01 Lv4：「このバトルの間、破壊された相手のスピリットすべての上のコアすべてはボイドに置かれる」
  const atkUnit =
    state.phase === 'attack' && state.battle.attackerUid
      ? state.players[state.activePlayer].field.find((u) => u.uid === state.battle.attackerUid)
      : undefined;
  const sendDestroyedCoresToVoid =
    Boolean(atkUnit && atkUnit.owner === oppIdx) &&
    getActiveUnitClauses(atkUnit!, catalog).some(({ clause }) =>
      /このバトルの間、破壊された相手のスピリットすべての上のコアすべてはボイドに置かれる/.test(
        clause.body
      )
    );

  if (unit.cores > 0) {
    if (sendDestroyedCoresToVoid) {
      // 靈魂能量依官方規則不會進入空間，僅一般能量送入空間
      if (unit.hasSoulCore) {
        p.reserve += 1;
        p.reserveHasSoulCore = true;
      }
      addLog(state, oppIdx, `受「幻羅星龍」Lv4 效果影響，被破壞靈魂卡上的一般能量全數送入空間！`, 'effect');
    } else {
      p.reserve += unit.cores;
      if (unit.hasSoulCore) {
        p.reserveHasSoulCore = true;
      }
    }
  }

  // BS12-X05 戰神乙女維爾潔 Lv2：系統：「光導」/「天霊」を持つ自分のスピリットすべては、相手によって破壊されたとき手札に戻る
  const returnToHandOnDestroy =
    card &&
    (card.systemsJa.includes('光導') || card.systemsJa.includes('天霊')) &&
    p.field.some((ally) =>
      getActiveUnitClauses(ally, catalog).some(({ clause }) =>
        /系統：「光導」\/「天霊」を持つ自分のスピリットすべては、相手によって破壊されたとき手札に戻る/.test(
          clause.body
        )
      )
    );

  if (returnToHandOnDestroy) {
    p.hand.push({ uid: unit.uid, cardId: unit.cardId });
  } else {
    p.trash.unshift({ uid: unit.uid, cardId: unit.cardId });
  }

  const wasAttacker = state.battle.attackerUid === unit.uid;
  const wasBlocker = state.battle.blockerUid === unit.uid;
  if (wasAttacker) state.battle.attackerUid = null;
  if (wasBlocker) state.battle.blockerUid = null;

  addLog(
    state,
    ownerIdx,
    `「${card?.name ?? unit.cardId}」被破壞（${reason}），${
      returnToHandOnDestroy ? '因友軍效果返回手牌' : '移至廢棄區'
    }。`,
    'battle'
  );

  triggerOnOpponentSpiritDestroyed(state, oppIdx, catalog, (pi, c, u) =>
    makeEffectCtx(state, catalog, pi, c, { sourceUnit: u })
  );

  tryTriggerUndying(state, ownerIdx, destroyedCost, catalog);

  if (attachedBraves.length > 0) {
    handleBravesOnUnitLeaveField(
      state,
      ownerIdx,
      attachedBraves,
      {
        reason,
        wasAttacker,
        wasBlocker,
        originalExhausted: unit.exhausted,
        destination: returnToHandOnDestroy ? 'hand' : 'trash',
        defaultResumeSubStep,
      },
      catalog
    );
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
  pushCardToZone(p, { uid: unit.uid, cardId: unit.cardId }, dest);

  const wasAttacker = state.battle.attackerUid === unit.uid;
  const wasBlocker = state.battle.blockerUid === unit.uid;
  if (wasAttacker) state.battle.attackerUid = null;
  if (wasBlocker) state.battle.blockerUid = null;

  const destLabel = dest === 'deck_bottom' ? '牌組底' : dest === 'deck_top' ? '牌組頂' : '手牌';
  addLog(
    state,
    ownerIdx,
    `「${catalog[unit.cardId]?.name ?? unit.cardId}」返回${destLabel}！`,
    'effect'
  );

  const attachedBraves = getAttachedBraves(unit);
  if (attachedBraves.length > 0) {
    handleBravesOnUnitLeaveField(
      state,
      ownerIdx,
      attachedBraves,
      {
        reason: `合體對象返回${destLabel}`,
        wasAttacker,
        wasBlocker,
        originalExhausted: unit.exhausted,
        destination: dest,
      },
      catalog
    );
  }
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
    if (state.battle.isDesignatedAttack) {
      // 官方裁定：指定靈魂卡攻擊時，若被指定對象於阻擋前離場，不會對防禦方生命值造成傷害！
      addLog(
        state,
        defIdx,
        `【戰鬥結算】指定攻擊的目標靈魂卡已離場，防禦方生命值不受傷害。`,
        'battle'
      );
    } else if (attacker && !state.battle.preventLifeDamage) {
      const fieldGuardName = checkFieldLifeProtection(attacker, state, catalog);
      // BS11-X06 Lv3：「このスピリットが回復状態の間、相手のライフを減らせない」
      const selfRefreshedNoLifeDmg =
        !attacker.exhausted &&
        getActiveUnitClauses(attacker, catalog).some(({ clause }) =>
          /このスピリットが回復状態の間、相手のライフを減らせない/.test(clause.body)
        );

      if (fieldGuardName) {
        addLog(
          state,
          defIdx,
          `【戰鬥結算】受「${fieldGuardName}」常駐保護效果影響，生命值未減少！`,
          'battle'
        );
      } else if (selfRefreshedNoLifeDmg) {
        addLog(
          state,
          atkIdx,
          `【戰鬥結算】「${catalog[attacker.cardId]?.name}」處於回復狀態期間無法減少對手生命值。`,
          'battle'
        );
      } else {
        let dmg = getUnitSymbols(attacker, catalog, atkPlayer);
        if (
          state.battle.maxLifeLossThisBattle !== null &&
          state.battle.maxLifeLossThisBattle !== undefined
        ) {
          dmg = Math.min(dmg, state.battle.maxLifeLossThisBattle);
        }
        let actualDmg = Math.min(defPlayer.life, dmg);
        if (state.battle.lifeFloorZeroProtected && defPlayer.life - actualDmg <= 0) {
          actualDmg = Math.max(0, defPlayer.life - 1);
        }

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
        } else if (state.battle.lifeFloorZeroProtected) {
          addLog(state, defIdx, `【戰鬥結算】護盾保護生效！生命值維持 1 點不歸零！`, 'battle');
        }
      }
    } else if (state.battle.preventLifeDamage) {
      addLog(state, defIdx, `【戰鬥結算】因防禦效果，生命值未減少！`, 'battle');
    }
  } else if (attacker && blocker) {
    const atkBp = unitBpNow(state, attacker, catalog);
    const blkBp = unitBpNow(state, blocker, catalog);
    const atkColorsBefore = getUnitColors(attacker, catalog);
    const atkName = catalog[attacker.cardId]?.name ?? attacker.cardId;
    const blkName = catalog[blocker.cardId]?.name ?? blocker.cardId;

    addLog(
      state,
      null,
      `【BP 比較】攻擊方「${atkName}」(BP ${atkBp}) VS 阻擋方「${blkName}」(BP ${blkBp})！`,
      'battle'
    );

    if (atkBp > blkBp) {
      destroyUnit(state, defIdx, blocker.uid, 'BP比較落敗', catalog, true, 'finish_battle');
      const atkCard = catalog[attacker.cardId];
      if (atkCard && atkPlayer.field.some((u) => u.uid === attacker.uid)) {
        triggerOnBattleWinDestroy(
          attacker,
          makeEffectCtx(state, catalog, atkIdx, atkCard, { sourceUnit: attacker })
        );
      }
    } else if (blkBp > atkBp) {
      destroyUnit(state, atkIdx, attacker.uid, 'BP比較落敗', catalog, true, 'finish_battle');
      const blkCard = catalog[blocker.cardId];
      if (blkCard && defPlayer.field.some((u) => u.uid === blocker.uid)) {
        triggerOnBattleWinDestroy(
          blocker,
          makeEffectCtx(state, catalog, defIdx, blkCard, { sourceUnit: blocker })
        );
      }
      // 【呪擊】於戰鬥結束時破壞阻擋者（嚴格檢查阻擋者是否持有對應屬性【裝甲】／【重裝甲】！）
      if (state.battle.curseActive && defPlayer.field.some((u) => u.uid === blocker.uid)) {
        if (hasArmorAgainst(blocker, atkColorsBefore, catalog, defPlayer)) {
          addLog(
            state,
            defIdx,
            `「${blkName}」憑藉【裝甲】抵禦了攻擊方的【呪擊】效果！`,
            'effect'
          );
        } else {
          destroyUnit(state, defIdx, blocker.uid, '【呪擊】效果', catalog, false, 'finish_battle');
        }
      }
    } else {
      destroyUnit(state, atkIdx, attacker.uid, 'BP相同同歸於盡', catalog, true, 'finish_battle');
      destroyUnit(state, defIdx, blocker.uid, 'BP相同同歸於盡', catalog, true, 'finish_battle');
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
      u.tempColorlessBattle = false;
    }
  }
  enforceBraveConditions(state, catalog);

  const shouldEndAttackStep = state.battle.endAttackStepPending;
  state.battle = createEmptyBattle();
  addLog(state, null, `【戰鬥結束】可繼續宣告下一次攻擊，或結束攻擊階段。`, 'battle');

  if (shouldEndAttackStep) {
    addLog(state, state.activePlayer, `因卡牌效果強制結束攻擊階段！`, 'system');
    endTurn(state, catalog);
  }
}

/**
 * 靈動時機（第 1 次）結束進入宣告阻擋步驟時，若為「指定靈魂卡攻擊」，自動強制目標進行阻擋！
 */
function advanceFromFlash1ToBlock(state: GameState, catalog: CardCatalog): void {
  const atkIdx = state.activePlayer;
  const defIdx: PlayerIndex = atkIdx === 0 ? 1 : 0;
  const atkPlayer = state.players[atkIdx];
  const defPlayer = state.players[defIdx];

  if (state.battle.isDesignatedAttack && state.battle.forcedBlockerUid) {
    const attacker = atkPlayer.field.find((u) => u.uid === state.battle.attackerUid);
    const forced = defPlayer.field.find((u) => u.uid === state.battle.forcedBlockerUid);

    if (attacker && forced && !attacker.cannotBeBlockedBattle) {
      forced.exhausted = true;
      state.battle.blockerUid = forced.uid;
      addLog(
        state,
        defIdx,
        `【指定攻擊】對手「${catalog[forced.cardId]?.name}」被指定為攻擊目標，強制進行阻擋！`,
        'battle'
      );
      const bCard = catalog[forced.cardId];
      if (bCard) {
        triggerOnBlockEffects(
          makeEffectCtx(state, catalog, defIdx, bCard, { sourceUnit: forced })
        );
      }
      if (checkWinner(state)) return;
      if (state.battle.subStep === 'brave_leave_choice') return;
      state.battle.subStep = 'flash2';
      state.battle.flashTurn = defIdx;
      state.battle.flashConsecutivePasses = 0;
      addLog(state, null, `進入【靈動時機（第2次）】，由防禦方優先行動。`, 'battle');
      return;
    } else {
      // 指定目標已離場，直接進入結算（不對生命值造成傷害）
      resolveBattle(state, catalog);
      return;
    }
  }

  state.battle.subStep = 'block';
  addLog(state, null, `靈動時機（第1次）結束，進入【宣告阻擋】步驟！`, 'battle');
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

  // 起始手牌調度：嚴格遵守 Eternal Ver.17.0 P.10「依先攻、後攻的順序決定是否重新抽牌」
  if (state.phase === 'mulligan') {
    if (action.type !== 'MULLIGAN') {
      return { ok: false, error: '目前為起始調度階段，請先決定是否重抽手牌' };
    }
    const p = state.players[playerIndex];
    if (p.mulliganDone) {
      return { ok: false, error: '您已完成起始調度，等待對手決定中' };
    }
    if (playerIndex !== state.firstPlayer && !state.players[state.firstPlayer].mulliganDone) {
      return { ok: false, error: '依官方規則，請先等待先攻玩家完成起始手牌調度' };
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

  // 合體靈魂卡離開場地選擇（支援佇列與繼續戰鬥！）
  if (state.battle.subStep === 'brave_leave_choice' && state.battle.pendingBraveLeave) {
    const pending = state.battle.pendingBraveLeave;
    if (action.type !== 'RESOLVE_BRAVE_LEAVE' || playerIndex !== pending.playerIndex) {
      return { ok: false, error: '目前正等待決定合體卡是否留在場上' };
    }
    const p = state.players[pending.playerIndex];
    const bCard = catalog[pending.brave.cardId];
    const lv1Core = bCard?.levels[0]?.core ?? 1;
    const dest = pending.destination ?? 'trash';

    if (action.keepOnField) {
      const cores = Math.max(lv1Core, action.coresFromReserve);
      const avail = getTotalPayableCores(p, catalog, state);
      if (avail < cores) {
        return { ok: false, error: `可用能量不足（至少需要 ${lv1Core} 個）` };
      }
      const placed = takeCoresForPlacement(state, pending.playerIndex, cores, false, catalog);
      const newUnit: FieldUnit = {
        uid: pending.brave.uid,
        cardId: pending.brave.cardId,
        owner: pending.playerIndex,
        cores: placed.cores,
        hasSoulCore: placed.hasSoulCore,
        exhausted: pending.originalExhausted,
        brave: null,
        braves: [],
        tempBpTurn: 0,
        tempBpBattle: 0,
        tempSymbolsTurn: 0,
        tempKeywordsTurn: [],
        assaultUsedThisTurn: 0,
        cannotBeBlockedBattle: false,
      };
      p.field.push(newUnit);
      // 官方規則 P.38：攻擊／阻擋中離場且合體卡留在場上時，改由該合體卡繼續進行攻擊／阻擋！
      if (pending.wasAttacker && !state.battle.attackerUid) {
        state.battle.attackerUid = newUnit.uid;
      }
      if (pending.wasBlocker && !state.battle.blockerUid) {
        state.battle.blockerUid = newUnit.uid;
      }
      checkAnnihilation(state, pending.playerIndex, catalog);
      addLog(
        state,
        pending.playerIndex,
        `合體卡「${bCard?.name}」放置 ${placed.cores} 個能量以靈魂狀態留在場上${
          pending.wasAttacker ? '並繼續進行攻擊' : pending.wasBlocker ? '並繼續進行阻擋' : ''
        }！`,
        'battle'
      );
    } else {
      pushCardToZone(p, { uid: pending.brave.uid, cardId: pending.brave.cardId }, dest);
      const destLabel =
        dest === 'hand' ? '手牌' : dest === 'deck_top' ? '牌組頂' : dest === 'deck_bottom' ? '牌組底' : '廢棄區';
      addLog(
        state,
        pending.playerIndex,
        `合體卡「${bCard?.name}」隨合體對象移至${destLabel}。`,
        'battle'
      );
    }

    // 處理佇列下一筆或恢復原階段／戰鬥步驟
    if (state.battle.pendingBraveLeaves && state.battle.pendingBraveLeaves.length > 0) {
      state.battle.pendingBraveLeaves.shift();
    }
    syncPendingBravePointer(state);

    if (state.battle.pendingBraveLeave) {
      state.battle.subStep = 'brave_leave_choice';
      return { ok: true };
    }

    const resume = pending.resumeSubStep ?? (state.phase === 'attack' ? 'finish_battle' : 'none');
    if (resume === 'finish_battle') {
      finishBattle(state, catalog);
    } else if (resume === 'flash1' || resume === 'block' || resume === 'flash2') {
      state.battle.subStep = resume;
    } else {
      state.battle.subStep = 'idle';
    }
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
          advanceFromFlash1ToBlock(state, catalog);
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
      const afterMagicStep = state.battle.subStep as BattleSubStep;
      if (res.ok && state.phase === 'attack' && afterMagicStep !== 'idle') {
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
    const atkBp = atkUnit ? unitBpNow(state, atkUnit, catalog) : undefined;

    const legalBlockers = def.field.filter(
      (u) =>
        !u.exhausted &&
        !unitCannotBlock(u, catalog, atkBp, def) &&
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
    if (unitCannotBlock(blocker, catalog, atkBp, def)) {
      return { ok: false, error: '該靈魂卡目前持有「無法阻擋」限制' };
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

    if (checkWinner(state)) return { ok: true };
    const afterBlockStep = state.battle.subStep as BattleSubStep;
    if (afterBlockStep === 'brave_leave_choice') {
      // 若阻擋時效果觸發合體離場，待離場選擇完成後進入 flash2
      for (const item of state.battle.pendingBraveLeaves ?? []) {
        item.resumeSubStep = 'flash2';
      }
      state.battle.flashTurn = defIdx;
      state.battle.flashConsecutivePasses = 0;
      return { ok: true };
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
      const defIdx: PlayerIndex = playerIndex === 0 ? 1 : 0;
      const opp = state.players[defIdx];
      const unit = p.field.find((u) => u.uid === action.attackerUid);
      if (!unit) return { ok: false, error: '找不到攻擊靈魂卡' };
      if (unit.exhausted) return { ok: false, error: '疲勞狀態的靈魂卡無法攻擊' };

      const restriction = getUnitAttackRestriction(unit, state, catalog);
      if (restriction) {
        return { ok: false, error: restriction };
      }

      let forcedBlockerUid: string | null = null;
      let isDesignatedAttack = false;
      if (action.designatedTargetUid) {
        const desFilter = getDesignatedAttackFilter(unit, p, catalog);
        if (!desFilter) {
          return { ok: false, error: '此靈魂卡目前不具備「指定對手靈魂卡攻擊」效果' };
        }
        const target = opp.field.find((u) => u.uid === action.designatedTargetUid);
        if (!target || !desFilter(target)) {
          return { ok: false, error: '無法指定該對手靈魂卡作為攻擊目標（狀態或條件不符）' };
        }
        if (hasArmorAgainst(target, getUnitColors(unit, catalog), catalog, opp)) {
          return { ok: false, error: '對手該靈魂卡持有對應屬性【裝甲】，無法被指定攻擊！' };
        }
        forcedBlockerUid = target.uid;
        isDesignatedAttack = true;
      }

      unit.exhausted = true;

      // 支援 BS13-X04 / BS08-X32 等「このスピリット以外の系統：…を持つ自分のスピリットが疲労したとき、このスピリットは回復する」
      const atkCard = catalog[unit.cardId];
      if (atkCard) {
        for (const ally of p.field) {
          if (ally.uid === unit.uid || !ally.exhausted) continue;
          for (const { clause, sourceCard } of getActiveUnitClauses(ally, catalog)) {
            if (/を持つ自分のスピリットが疲労したとき、このスピリットは回復する/.test(clause.body)) {
              const sysMatches = [...clause.body.matchAll(/「([^」]+)」/g)].map((m) => m[1]);
              if (sysMatches.some((s) => atkCard.systemsJa.includes(s))) {
                ally.exhausted = false;
                addLog(state, playerIndex, `【效果】「${sourceCard.name}」因友軍疲勞而連動回復！`, 'effect');
              }
            }
          }
        }
      }

      state.battle = {
        ...createEmptyBattle(),
        subStep: 'flash1',
        attackerUid: unit.uid,
        forcedBlockerUid,
        isDesignatedAttack,
        flashTurn: defIdx,
      };

      const targetDesc =
        isDesignatedAttack && forcedBlockerUid
          ? `（指定攻擊對手「${catalog[opp.field.find((u) => u.uid === forcedBlockerUid)?.cardId ?? '']?.name}」！）`
          : '';
      addLog(
        state,
        playerIndex,
        `${p.name} 以「${atkCard?.name ?? unit.cardId}」(BP ${unitBpNow(state, unit, catalog)}, 標誌 ${getUnitSymbols(unit, catalog, p)}) 宣告攻擊！${targetDesc}`,
        'battle'
      );

      if (atkCard) {
        triggerOnAttackEffects(
          makeEffectCtx(state, catalog, playerIndex, atkCard, { sourceUnit: unit }),
          action.useAssaultNexusUid
        );
      }

      if (!checkWinner(state) && state.battle.subStep !== 'brave_leave_choice') {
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

  if (card.category === 'brave' && !action.targetUnitUid && isSpiritModeBraveForbidden(state, pIdx, catalog)) {
    return { ok: false, error: '受對手場地效果限制，無法將合體卡以靈魂狀態召喚上場！' };
  }

  // 計算減輕後費用（在支付與【転召】前依場地標誌決定，符合官方規則 P.25-28）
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

  // 檢查【転召】條件（BS05–BS12 共 106 張【転召】靈魂卡！）
  const ascReq = parseAscensionRequirement(card);
  let ascTribute: FieldUnit | undefined;
  let ascUsesExhaustSub = false;

  const minLv1Core = directBraveTarget ? 0 : card.levels[0]?.core ?? 1;
  const initCores = directBraveTarget ? 0 : Math.max(minLv1Core, action.initialCores);
  const totalNeeded = actualCost + initCores;

  if (ascReq) {
    const candidates = p.field.filter((u) => canServeAsAscensionTribute(u, ascReq, catalog, state));
    if (candidates.length === 0) {
      return {
        ok: false,
        error: `無法召喚：場上沒有符合${ascReq.raw}條件的己方靈魂卡可作為轉召對象！`,
      };
    }
    if (action.ascensionUnitUid) {
      ascTribute = candidates.find((u) => u.uid === action.ascensionUnitUid);
      if (!ascTribute) {
        return { ok: false, error: `所選靈魂卡不符合${ascReq.raw}條件` };
      }
    } else {
      // 優先選擇具備疲勞代替轉召（如 BS05-007）、或未持有靈魂能量且能量最少的合格靈魂卡
      ascTribute = [...candidates].sort((a, b) => {
        const subA = hasAscensionExhaustSubstitute(a, catalog) ? 0 : 1;
        const subB = hasAscensionExhaustSubstitute(b, catalog) ? 0 : 1;
        if (subA !== subB) return subA - subB;
        const soulA = a.hasSoulCore && ascReq.destination === 'void' ? 1 : 0;
        const soulB = b.hasSoulCore && ascReq.destination === 'void' ? 1 : 0;
        if (soulA !== soulB) return soulA - soulB;
        return a.cores - b.cores;
      })[0];
    }

    ascUsesExhaustSub = hasAscensionExhaustSubstitute(ascTribute, catalog);

    if (
      !ascUsesExhaustSub &&
      ascTribute.hasSoulCore &&
      ascReq.destination === 'void' &&
      p.reserve - actualCost <= 0
    ) {
      return {
        ok: false,
        error: `靈魂能量不可送入空間（ボイド）！請先將「${catalog[ascTribute.cardId]?.name}」上的靈魂能量移開後再進行【転召】。`,
      };
    }

    const totalPayable = getTotalPayableCores(p, catalog, state);
    const availOutsideTribute = totalPayable - (ascUsesExhaustSub ? 0 : ascTribute.cores);
    if (availOutsideTribute < totalNeeded) {
      return {
        ok: false,
        error: `能量不足！除【転召】祭品外仍需支付 ${actualCost} ＋ 維持能量 ${initCores}（共 ${totalNeeded}，可用 ${availOutsideTribute}）`,
      };
    }
  } else {
    const payable = getTotalPayableCores(
      p,
      catalog,
      state,
      directBraveTarget ? directBraveTarget.uid : undefined
    );
    if (payable < totalNeeded) {
      return {
        ok: false,
        error: `能量不足！原費 ${card.cost} 減輕 ${reducedBy} → 實付 ${actualCost} ＋ 維持能量 ${initCores}（共需 ${totalNeeded}，目前可用 ${payable}）`,
      };
    }
  }

  const summonExhausted = shouldSummonExhaustedInMain(state, card, catalog);

  // 1. 支付費用（保護直接合體對象 Lv1 能量與【転召】祭品能量，延後消滅判定）
  const payRes = payCost(state, pIdx, actualCost, catalog, {
    deferAnnihilation: true,
    preserveLv1UnitUid: directBraveTarget?.uid,
    excludeUnitUid: ascTribute && !ascUsesExhaustSub ? ascTribute.uid : undefined,
  });
  if (!payRes.ok) return payRes;

  // 2. 若有【転召】，於召喚費用支付後立即執行轉召處理！
  if (ascReq && ascTribute) {
    const tribName = catalog[ascTribute.cardId]?.name ?? ascTribute.cardId;
    if (ascUsesExhaustSub) {
      ascTribute.exhausted = true;
      addLog(
        state,
        pIdx,
        `${ascReq.raw}：「${tribName}」發揮效果，以疲勞自身代替移除其上能量！`,
        'effect'
      );
    } else {
      const removed = ascTribute.cores;
      const hadSoul = ascTribute.hasSoulCore;
      ascTribute.cores = 0;
      ascTribute.hasSoulCore = false;
      if (ascReq.destination === 'trash') {
        p.trashCores += removed;
        if (hadSoul) p.trashHasSoulCore = true;
      } else if (hadSoul) {
        // 若預備區仍有一般能量，自動以一般能量代替送入空間以保護靈魂能量不消失
        p.reserveHasSoulCore = true;
      }
      addLog(
        state,
        pIdx,
        `${ascReq.raw}：將「${tribName}」上的全部 ${removed} 個能量置於${
          ascReq.destination === 'trash' ? '廢棄區' : '空間'
        }！`,
        'action'
      );
    }
  }

  p.hand.splice(hIdx, 1);

  if (directBraveTarget) {
    const nextBraves = [...getAttachedBraves(directBraveTarget), { uid: inst.uid, cardId: inst.cardId }];
    setAttachedBraves(directBraveTarget, nextBraves);
    if (summonExhausted) directBraveTarget.exhausted = true;
    checkAnnihilation(state, pIdx, catalog);
    addLog(
      state,
      pIdx,
      `${p.name} 支付費用 ${actualCost}${reducedBy > 0 ? `（減輕 ${reducedBy}）` : ''}，直接合體召喚「${card.name}」至「${catalog[directBraveTarget.cardId]?.name}」（目前合體數：${nextBraves.length}）！`,
      'action'
    );
    triggerOnSummonEffects(
      makeEffectCtx(state, catalog, pIdx, card, {
        sourceUnit: directBraveTarget,
        targetUid: action.effectTargetUid,
        targetOwner: action.effectTargetOwner,
      })
    );
    enforceBraveConditions(state, catalog);
    checkWinner(state);
    return { ok: true };
  }

  // 3. 放置維持能量
  const placed = takeCoresForPlacement(state, pIdx, initCores, Boolean(action.useSoulCore), catalog);
  const newUnit: FieldUnit = {
    uid: inst.uid,
    cardId: inst.cardId,
    owner: pIdx,
    cores: placed.cores,
    hasSoulCore: placed.hasSoulCore,
    exhausted: summonExhausted,
    brave: null,
    braves: [],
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
    `${p.name} 支付費用 ${actualCost}${reducedBy > 0 ? `（減輕 ${reducedBy}）` : ''}，召喚「${card.name}」（放置 ${newUnit.cores} 能量，Lv${getUnitLevel(newUnit, catalog)} / BP ${unitBpNow(state, newUnit, catalog)}${summonExhausted ? '・疲勞狀態登場' : ''}）！`,
    'action'
  );

  triggerOnSummonEffects(
    makeEffectCtx(state, catalog, pIdx, card, {
      sourceUnit: newUnit,
      targetUid: action.effectTargetUid,
      targetOwner: action.effectTargetOwner,
    })
  );
  enforceBraveConditions(state, catalog);
  checkWinner(state);
  return { ok: true };
}

/**
 * 依據官方規則（Eternal Ver.17.0 P.28）移動能量以維持新召喚或分離之靈魂卡：
 * 嚴格排除持有「無法移除能量」保護的靈魂卡，並確保靈魂能量永遠精確守恆！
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
      !tookSoul && p.reserveHasSoulCore && (preferSoulCore || t === p.reserve);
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
      const shouldTakeSoul = !tookSoul && n.hasSoulCore && (preferSoulCore || t === n.cores);
      n.cores -= t;
      if (shouldTakeSoul) {
        n.hasSoulCore = false;
        tookSoul = true;
      }
      took += t;
      rem -= t;
    }
  }

  // 優先取各靈魂卡高於 Lv1 需求的多餘能量（跳過無法移除能量的靈魂卡）
  if (rem > 0) {
    for (const u of p.field) {
      if (rem <= 0) break;
      if (u.uid === excludeUnitUid) continue;
      if (hasCoreRemovalImmunity(u, catalog, state, { byOwner: true })) continue;
      const lv1 = catalog[u.cardId]?.levels[0]?.core ?? 1;
      const spare = Math.max(0, u.cores - lv1);
      if (spare <= 0) continue;
      const t = Math.min(rem, spare);
      const shouldTakeSoul = !tookSoul && u.hasSoulCore && preferSoulCore;
      u.cores -= t;
      if (shouldTakeSoul) {
        u.hasSoulCore = false;
        tookSoul = true;
      }
      took += t;
      rem -= t;
    }
  }

  // 若仍不足，允許取走場地 Lv1 靈魂卡的能量（跳過無法移除能量的靈魂卡）
  if (rem > 0) {
    for (const u of p.field) {
      if (rem <= 0) break;
      if (u.uid === excludeUnitUid || u.cores <= 0) continue;
      if (hasCoreRemovalImmunity(u, catalog, state, { byOwner: true })) continue;
      const t = Math.min(rem, u.cores);
      const shouldTakeSoul = !tookSoul && u.hasSoulCore && (preferSoulCore || t === u.cores);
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
  if (getTotalPayableCores(p, catalog, state) < actualCost + initCores) {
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
  const oppIdx: PlayerIndex = pIdx === 0 ? 1 : 0;
  const opp = state.players[oppIdx];
  const hIdx = p.hand.findIndex((c) => c.uid === action.handUid);
  if (hIdx === -1) return { ok: false, error: '手牌中找不到該魔法卡' };
  const inst = p.hand[hIdx];
  const card = catalog[inst.cardId];
  if (!card || card.category !== 'magic') return { ok: false, error: '此卡並非魔法卡' };

  const timings = getMagicTimings(card);
  if (action.timing === 'main' && !timings.hasMain) {
    return { ok: false, error: '此魔法卡沒有主要效果，請改以靈動效果發動' };
  }
  if (action.timing === 'flash' && !timings.hasFlash) {
    return { ok: false, error: '此魔法卡沒有靈動效果，僅能於主要階段發動主要效果' };
  }
  if (state.phase === 'main' && action.timing === 'flash' && isFlashEffectForbiddenInMainStep(card)) {
    return { ok: false, error: '此卡效果記載「不能於主要階段使用」' };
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

  const inBattleBefore = state.phase === 'attack' && state.battle.subStep !== 'idle';

  // 檢查對手【氷壁：色】抵銷魔法卡（官方規則：於『對手的回合』當對手使用對應顏色魔法時，可疲勞自身將該魔法效果無效化！）
  const cannotBeNegated = /無効にされない/.test(card.effectsJa.join('\n'));
  if (state.activePlayer === pIdx && !cannotBeNegated) {
    const iceWall = findIceWallResponder(opp, card.colors, catalog);
    if (iceWall) {
      if (iceWall.substituteNexus) {
        iceWall.substituteNexus.exhausted = true;
      } else {
        iceWall.unit.exhausted = true;
      }
      addLog(
        state,
        oppIdx,
        `【氷壁】${opp.name} 的「${catalog[iceWall.unit.cardId]?.name}」發動冰壁（${
          iceWall.substituteNexus
            ? `代替疲勞核心卡「${catalog[iceWall.substituteNexus.cardId]?.name}」`
            : '疲勞自身'
        }），將魔法卡「${card.name}」的效果無效化！`,
        'effect'
      );
      p.trash.unshift(inst);
      if (inBattleBefore && state.phase === 'attack' && state.battle.subStep !== 'idle') {
        state.battle.usedMagicsThisBattle.push({
          playerIndex: pIdx,
          uid: inst.uid,
          cardId: inst.cardId,
        });
      }
      return { ok: true };
    }
  }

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
  if (inBattleBefore && state.phase === 'attack' && state.battle.subStep !== 'idle') {
    state.battle.usedMagicsThisBattle.push({
      playerIndex: pIdx,
      uid: inst.uid,
      cardId: inst.cardId,
    });
  }
  enforceBraveConditions(state, catalog);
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
  if (!target) {
    return { ok: false, error: '找不到【覺醒／超覺醒】目標靈魂卡' };
  }
  const awakenType = getAwakenType(target, catalog, p);
  if (!awakenType) {
    return { ok: false, error: '目標靈魂卡於目前 Lv 並不持有【覺醒】或【超覺醒】' };
  }

  // 支援 BS13-002 Lv2：使用【超覚醒】時可改從預備區放置能量
  if (action.fromReserve) {
    if (awakenType !== 'super' || !canSuperAwakenFromReserve(p, catalog)) {
      return { ok: false, error: '目前場上沒有允許從預備區進行【超覺醒】的效果' };
    }
    if (p.reserve < 1) return { ok: false, error: '預備區能量不足' };
    const amount = Math.max(1, Math.min(action.amount, p.reserve));
    const moveSoul = p.reserveHasSoulCore && (Boolean(action.moveSoulCore) || amount === p.reserve);
    p.reserve -= amount;
    target.cores += amount;
    if (moveSoul) {
      p.reserveHasSoulCore = false;
      target.hasSoulCore = true;
    }
    target.exhausted = false;
    addLog(
      state,
      pIdx,
      `【超覺醒】從預備區將 ${amount} 個能量移至「${catalog[target.cardId]?.name}」（BP ${unitBpNow(state, target, catalog)}），並回復自身！`,
      'effect'
    );
    return { ok: true };
  }

  const source = p.field.find((u) => u.uid === action.sourceUnitUid);
  if (!source || target.uid === source.uid) {
    return { ok: false, error: '請選擇不同的己方靈魂卡進行【覺醒／超覺醒】能量轉移' };
  }
  if (hasCoreRemovalImmunity(source, catalog, state, { byOwner: true })) {
    return { ok: false, error: `「${catalog[source.cardId]?.name}」持有無法移除能量效果，不可從其上移走能量！` };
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
    braves: [],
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
    makeEffectCtx(state, catalog, pIdx, card, {
      sourceUnit: newUnit,
      targetUid: action.effectTargetUid,
      targetOwner: action.effectTargetOwner,
    })
  );
  // BS11-X03 合體 Lv2：【神速】を持つ自分のスピリットが召喚されたとき、このスピリットは回復する
  for (const ally of p.field) {
    if (ally.uid === newUnit.uid || !ally.exhausted) continue;
    for (const { clause, sourceCard } of getActiveUnitClauses(ally, catalog)) {
      if (/【神速】を持つ自分のスピリットが召喚されたとき、このスピリットは回復する/.test(clause.body)) {
        ally.exhausted = false;
        addLog(state, pIdx, `【效果】「${sourceCard.name}」因【神速】召喚連動回復！`, 'effect');
      }
    }
  }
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

  if (
    action.from.zone === action.to.zone &&
    (action.from.zone === 'reserve' ||
      ((action.from.zone === 'unit' || action.from.zone === 'nexus') &&
        (action.to.zone === 'unit' || action.to.zone === 'nexus') &&
        action.from.uid === action.to.uid))
  ) {
    return { ok: false, error: '能量移動來源與目標不可相同' };
  }

  if (action.from.zone === 'unit') {
    const srcUnit = p.field.find((f) => f.uid === (action.from as { zone: 'unit'; uid: string }).uid);
    if (srcUnit && hasCoreRemovalImmunity(srcUnit, catalog, state, { byOwner: true })) {
      return {
        ok: false,
        error: `「${catalog[srcUnit.cardId]?.name}」持有「無法移除能量」效果，雙方皆不可將其上的能量移走！`,
      };
    }
  }

  const getPool = (
    loc: CoreLocation
  ): {
    get: () => number;
    set: (v: number) => void;
    getSoul: () => boolean;
    setSoul: (v: boolean) => void;
    label: string;
  } | null => {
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
  const nextBraves = [...getAttachedBraves(target), { uid: braveUnit.uid, cardId: braveUnit.cardId }];
  setAttachedBraves(target, nextBraves);

  addLog(
    state,
    pIdx,
    `【合體】「${bCard.name}」與「${catalog[target.cardId]?.name}」完成合體（合體數 ${nextBraves.length}，總 BP ${unitBpNow(state, target, catalog)}）！`,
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
  const attachedList = unit ? getAttachedBraves(unit) : [];
  if (!unit || attachedList.length === 0) return { ok: false, error: '目標並非合體靈魂卡' };

  if (isSpiritModeBraveForbidden(state, pIdx, catalog)) {
    return { ok: false, error: '受對手場地效果限制，無法將合體卡分離為靈魂狀態！' };
  }

  const bIdx = action.braveUid ? attachedList.findIndex((b) => b.uid === action.braveUid) : 0;
  if (bIdx === -1) return { ok: false, error: '找不到指定的合體卡' };
  const attached = attachedList[bIdx];
  const remaining = attachedList.filter((_, idx) => idx !== bIdx);

  const bCard = catalog[attached.cardId];
  const lv1Core = bCard?.levels[0]?.core ?? 1;
  const coresToPlace = Math.max(0, action.coresForBrave);

  setAttachedBraves(unit, remaining);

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

  if (getTotalPayableCores(p, catalog, state) < coresToPlace) {
    setAttachedBraves(unit, attachedList);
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
    braves: [],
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
  const srcBraves = src ? getAttachedBraves(src) : [];
  if (!src || !dst || src.uid === dst.uid || srcBraves.length === 0) {
    return { ok: false, error: '找不到交換來源或目標靈魂卡' };
  }

  const pickIdx = action.braveUid ? srcBraves.findIndex((b) => b.uid === action.braveUid) : 0;
  if (pickIdx === -1) return { ok: false, error: '找不到指定要交換的合體卡' };
  const movingBrave = srcBraves[pickIdx];
  const srcRemaining = srcBraves.filter((_, i) => i !== pickIdx);
  const dstBraves = getAttachedBraves(dst);

  // 若目標靈魂卡尚未滿合體上限（例如未合體或 BS13-X01 僅 1 合體），直接移動合體卡
  if (dstBraves.length < getMaxBraveCount(dst, catalog)) {
    setAttachedBraves(src, srcRemaining);
    const chk = canBraveCombine(catalog[movingBrave.cardId], dst, catalog);
    if (!chk.ok) {
      setAttachedBraves(src, srcBraves);
      return { ok: false, error: chk.reason };
    }
    setAttachedBraves(dst, [...dstBraves, movingBrave]);
    addLog(
      state,
      pIdx,
      `【合體交換】將「${catalog[movingBrave.cardId]?.name}」移交合體至「${catalog[dst.cardId]?.name}」！`,
      'action'
    );
    return { ok: true };
  }

  // 雙方各 1 張合體卡進行對調（Eternal Ver.17.0 P.37）
  const dstMoving = dstBraves[0];
  const dstRemaining = dstBraves.slice(1);
  setAttachedBraves(src, srcRemaining);
  setAttachedBraves(dst, dstRemaining);

  const chk1 = canBraveCombine(catalog[movingBrave.cardId], dst, catalog);
  const chk2 = canBraveCombine(catalog[dstMoving.cardId], src, catalog);
  if (!chk1.ok || !chk2.ok) {
    setAttachedBraves(src, srcBraves);
    setAttachedBraves(dst, dstBraves);
    return { ok: false, error: (!chk1.ok ? chk1.reason : chk2.reason) ?? '合體條件不符' };
  }

  setAttachedBraves(dst, [...dstRemaining, movingBrave]);
  setAttachedBraves(src, [...srcRemaining, dstMoving]);
  addLog(
    state,
    pIdx,
    `【合體交換】「${catalog[movingBrave.cardId]?.name}」與「${catalog[dstMoving.cardId]?.name}」互換合體對象！`,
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
      const moveSoul = p.lifeHasSoulCore && sub === p.life;
      p.life -= sub;
      p.reserve += sub;
      if (moveSoul) {
        p.lifeHasSoulCore = false;
        p.reserveHasSoulCore = true;
      }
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
      const maxRemovable = p.reserveHasSoulCore ? Math.max(0, p.reserve - 1) : p.reserve;
      const sub = Math.min(maxRemovable, Math.max(1, amt));
      p.reserve -= sub;
      addLog(
        state,
        actor,
        `【手動微調】${actorName} 從 ${p.name} 預備區移除 ${sub} 個一般能量回空間（靈魂能量保留）。`,
        'manual'
      );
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
          braves: [],
          tempBpTurn: 0,
          tempBpBattle: 0,
          tempSymbolsTurn: 0,
          tempKeywordsTurn: [],
          assaultUsedThisTurn: 0,
          cannotBeBlockedBattle: false,
        });
        checkAnnihilation(state, action.targetPlayer, catalog);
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
