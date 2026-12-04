import {
  CardColor,
  CardData,
  FieldUnit,
  GameState,
  PlayerIndex,
} from './types.js';
import {
  CardCatalog,
  getUnitBP,
  getUnitCost,
  getUnitKeywords,
  getUnitLevel,
  hasArmorAgainst,
} from './rules.js';

export interface EffectContext {
  state: GameState;
  catalog: CardCatalog;
  playerIndex: PlayerIndex;
  sourceCard: CardData;
  sourceUnit?: FieldUnit;
  targetUid?: string;
  targetOwner?: PlayerIndex;
  log: (text: string, kind?: 'effect' | 'battle' | 'system') => void;
  drawCards: (pIdx: PlayerIndex, count: number) => void;
  millCards: (pIdx: PlayerIndex, count: number) => void;
  destroyUnit: (ownerIdx: PlayerIndex, uid: string, reason: string) => void;
  bounceUnit: (ownerIdx: PlayerIndex, uid: string, toBottomDeck?: boolean) => void;
  checkAnnihilation: (pIdx: PlayerIndex) => void;
}

/**
 * 檢查某效果段落目前是否符合靈魂卡 Lv 條件
 */
function matchesLevelTag(effectText: string, currentLv: number): boolean {
  const m = effectText.match(/^[\[［](Lv\d(?:[-－~～]Lv\d)*)[^\]]*[\]］]/i);
  if (!m) return true;
  const lvSpec = m[1];
  return lvSpec.includes(`Lv${currentLv}`);
}

/**
 * 檢查某張卡在指定時機的文字段落
 */
function getMatchingEffectLines(
  card: CardData,
  currentLv: number,
  timingPatterns: RegExp[],
  isBraveAttached = false
): string[] {
  const sourceLines = card.effectsJa.length > 0 ? card.effectsJa : card.effects;
  const matched: string[] = [];
  for (const line of sourceLines) {
    if (isBraveAttached) {
      if (!/(?:《合体時》|【合体中】|【合體中】|《合體時》)/.test(line)) continue;
    } else if (card.category === 'spirit') {
      if (!matchesLevelTag(line, currentLv)) continue;
    }
    if (timingPatterns.some((re) => re.test(line))) {
      matched.push(line);
    }
  }
  return matched;
}

/**
 * 根據效果文字解析並自動執行常見 BS01–BS13 標準效果
 * 回傳 true 代表至少有執行一項自動化效果。
 */
export function executeParsedEffectText(
  text: string,
  ctx: EffectContext
): boolean {
  const { state, catalog, playerIndex, sourceCard } = ctx;
  const oppIndex: PlayerIndex = playerIndex === 0 ? 1 : 0;
  const self = state.players[playerIndex];
  const opp = state.players[oppIndex];
  let didSomething = false;

  // 1. 抽牌：デッキからX枚ドロー / 抽X張卡
  const drawMatch =
    text.match(/デッキから(\d+)枚ドロー/) || text.match(/抽\s*(\d+)\s*張/);
  if (drawMatch) {
    const n = Math.min(5, Number(drawMatch[1]));
    ctx.drawCards(playerIndex, n);
    ctx.log(`【效果】${sourceCard.name}：抽了 ${n} 張牌。`, 'effect');
    didSomething = true;
  }

  // 2. 增加能量：ボイドからコアX個を自分のリザーブ/ライフ/このスピリットに置く
  const coreGainMatch = text.match(
    /ボイドからコア(\d+)個を(?:自分の)?(リザーブ|ライフ|このスピリット)/
  );
  if (coreGainMatch) {
    const n = Math.min(4, Number(coreGainMatch[1]));
    const dest = coreGainMatch[2];
    if (dest === 'ライフ') {
      self.life += n;
      ctx.log(`【效果】${sourceCard.name}：從空間將 ${n} 個能量置於生命值。`, 'effect');
    } else if (dest === 'このスピリット' && ctx.sourceUnit) {
      ctx.sourceUnit.cores += n;
      ctx.log(`【效果】${sourceCard.name}：從空間將 ${n} 個能量置於自身。`, 'effect');
    } else {
      self.reserve += n;
      ctx.log(`【效果】${sourceCard.name}：從空間將 ${n} 個能量置於預備區。`, 'effect');
    }
    didSomething = true;
  }

  // 3. BP+ 增益（本回合或本次戰鬥）
  const bpPlusMatch = text.match(/BP\+(\d+)/);
  if (bpPlusMatch) {
    const amount = Number(bpPlusMatch[1]);
    const isAllSelf = /自分のスピリットすべて|所有己方靈魂卡/.test(text);
    const isBattleOnly = /このバトルの間|本次戰鬥期間/.test(text);
    const targets: FieldUnit[] = [];

    if (isAllSelf) {
      targets.push(...self.field);
    } else if (ctx.targetUid && ctx.targetOwner === playerIndex) {
      const u = self.field.find((f) => f.uid === ctx.targetUid);
      if (u) targets.push(u);
    } else if (ctx.sourceUnit) {
      targets.push(ctx.sourceUnit);
    } else if (state.battle.attackerUid) {
      const atk = self.field.find((f) => f.uid === state.battle.attackerUid);
      if (atk) targets.push(atk);
    } else if (state.battle.blockerUid) {
      const blk = self.field.find((f) => f.uid === state.battle.blockerUid);
      if (blk) targets.push(blk);
    } else if (self.field.length > 0) {
      targets.push(self.field[0]);
    }

    if (targets.length > 0) {
      for (const u of targets) {
        if (isBattleOnly) u.tempBpBattle += amount;
        else u.tempBpTurn += amount;
      }
      ctx.log(
        `【效果】${sourceCard.name}：${targets.length > 1 ? '全體己方靈魂卡' : catalog[targets[0].cardId]?.name ?? '目標'} BP +${amount}！`,
        'effect'
      );
      didSomething = true;
    }
  }

  // 4. BP- 弱化對手（黃/紫）
  const bpMinusMatch = text.match(/BP-(\d+)/);
  if (bpMinusMatch) {
    const amount = Number(bpMinusMatch[1]);
    const target = pickOpponentUnit(opp, ctx.targetUid, sourceCard.colors, catalog);
    if (target) {
      target.tempBpTurn -= amount;
      ctx.log(
        `【效果】${sourceCard.name}：${catalog[target.cardId]?.name} BP -${amount}。`,
        'effect'
      );
      if (/BP0になったら破壊|BP變為0/.test(text) && getUnitBP(target, catalog) <= 0) {
        ctx.destroyUnit(oppIndex, target.uid, `${sourceCard.name} BP歸零破壞`);
      }
      didSomething = true;
    }
  }

  // 5. 破壞對手 BP X 以下靈魂卡（紅/藍）
  const destroyBpMatch = text.match(/BP(\d+)以下の(?:相手の)?スピリット(\d+体|すべて)を破壊/);
  if (destroyBpMatch) {
    const maxBp = Number(destroyBpMatch[1]);
    const isAll = destroyBpMatch[2] === 'すべて';
    const count = isAll ? 99 : Number(destroyBpMatch[2].replace(/\D/g, '') || '1');
    const candidates = opp.field.filter(
      (u) =>
        getUnitBP(u, catalog) <= maxBp &&
        !hasArmorAgainst(u, sourceCard.colors, catalog)
    );
    const chosen = selectTargets(candidates, ctx.targetUid, count);
    if (chosen.length > 0) {
      for (const t of chosen) {
        ctx.destroyUnit(oppIndex, t.uid, sourceCard.name);
      }
      didSomething = true;
    }
  }

  // 6. 破壞疲勞狀態對手靈魂卡
  if (/疲労状態の相手のスピリット(\d+)体を破壊/.test(text)) {
    const m = text.match(/疲労状態の相手のスピリット(\d+)体を破壊/);
    const count = Number(m?.[1] ?? 1);
    const candidates = opp.field.filter(
      (u) => u.exhausted && !hasArmorAgainst(u, sourceCard.colors, catalog)
    );
    const chosen = selectTargets(candidates, ctx.targetUid, count);
    for (const t of chosen) {
      ctx.destroyUnit(oppIndex, t.uid, sourceCard.name);
      didSomething = true;
    }
  }

  // 7. 紫屬性：移除對手靈魂卡上的能量至預備區/廢棄區
  const coreRemoveMatch = text.match(
    /相手のスピリット(?:1体)?のコア(\d+)個を相手の(リザーブ|トラッシュ)に置く/
  );
  if (coreRemoveMatch) {
    const n = Number(coreRemoveMatch[1]);
    const dest = coreRemoveMatch[2];
    const target = pickOpponentUnit(opp, ctx.targetUid, sourceCard.colors, catalog);
    if (target && target.cores > 0) {
      const removed = Math.min(n, target.cores);
      const takeSoul = target.hasSoulCore && removed === target.cores;
      target.cores -= removed;
      if (takeSoul) target.hasSoulCore = false;
      if (dest === 'トラッシュ') {
        opp.trashCores += removed;
        if (takeSoul) opp.trashHasSoulCore = true;
      } else {
        opp.reserve += removed;
        if (takeSoul) opp.reserveHasSoulCore = true;
      }
      ctx.log(
        `【效果】${sourceCard.name}：移除對手「${catalog[target.cardId]?.name}」的 ${removed} 個能量至${dest === 'トラッシュ' ? '廢棄區' : '預備區'}。`,
        'effect'
      );
      ctx.checkAnnihilation(oppIndex);
      didSomething = true;
    }
  }

  // 8. 綠屬性：使對手靈魂卡疲勞
  const exhaustMatch = text.match(/相手のスピリット(\d+)体を疲労させる/);
  if (exhaustMatch) {
    const count = Number(exhaustMatch[1]);
    const candidates = opp.field.filter(
      (u) => !u.exhausted && !hasArmorAgainst(u, sourceCard.colors, catalog)
    );
    const chosen = selectTargets(candidates, ctx.targetUid, count);
    for (const t of chosen) {
      t.exhausted = true;
      ctx.log(`【效果】${sourceCard.name}：使對手「${catalog[t.cardId]?.name}」進入疲勞狀態！`, 'effect');
      didSomething = true;
    }
  }

  // 9. 使己方靈魂卡回復
  if (/自分のスピリット1体を回復させる|このスピリットは回復する|自分のスピリットすべてを回復させる/.test(text)) {
    if (/すべてを回復/.test(text)) {
      for (const u of self.field) u.exhausted = false;
      ctx.log(`【效果】${sourceCard.name}：所有己方靈魂卡回復！`, 'effect');
      didSomething = true;
    } else if (ctx.sourceUnit && /このスピリットは回復/.test(text)) {
      ctx.sourceUnit.exhausted = false;
      ctx.log(`【效果】${sourceCard.name}：自身回復！`, 'effect');
      didSomething = true;
    } else {
      const target =
        self.field.find((u) => u.uid === ctx.targetUid) ??
        self.field.find((u) => u.exhausted);
      if (target) {
        target.exhausted = false;
        ctx.log(`【效果】${sourceCard.name}：使「${catalog[target.cardId]?.name}」回復！`, 'effect');
        didSomething = true;
      }
    }
  }

  // 10. 白屬性：將對手靈魂卡返回手牌／牌組底
  const bounceMatch = text.match(/相手のスピリット(\d+)体を手札に戻す|相手のスピリット(\d+)体をデッキの下に戻す/);
  if (bounceMatch) {
    const toBottom = text.includes('デッキの下');
    const count = Number(bounceMatch[1] || bounceMatch[2] || '1');
    const candidates = opp.field.filter(
      (u) => !hasArmorAgainst(u, sourceCard.colors, catalog)
    );
    const chosen = selectTargets(candidates, ctx.targetUid, count);
    for (const t of chosen) {
      ctx.bounceUnit(oppIndex, t.uid, toBottom);
      didSomething = true;
    }
  }

  // 11. 藍屬性：破棄對手牌組上方 X 張卡
  const millMatch = text.match(/相手のデッキを上から(\d+)枚破棄/);
  if (millMatch) {
    const n = Number(millMatch[1]);
    ctx.millCards(oppIndex, n);
    ctx.log(`【效果】${sourceCard.name}：破棄對手牌組上方 ${n} 張卡！`, 'effect');
    didSomething = true;
  }

  // 12. 結束攻擊階段 / 生命值不減少（如絕甲冰盾、冰盾、防禦魔法）
  if (/アタックステップを終了する/.test(text)) {
    state.battle.endAttackStepPending = true;
    ctx.log(`【效果】${sourceCard.name}：本次戰鬥結束後將強制結束攻擊階段！`, 'effect');
    didSomething = true;
  }
  if (/自分のライフは減らない|ライフは減らない/.test(text)) {
    state.battle.preventLifeDamage = true;
    ctx.log(`【效果】${sourceCard.name}：本次戰鬥中防禦方生命值不會減少！`, 'effect');
    didSomething = true;
  }

  // 13. 無法被阻擋
  if (/ブロックされない/.test(text) && ctx.sourceUnit) {
    ctx.sourceUnit.cannotBeBlockedBattle = true;
    ctx.log(`【效果】${sourceCard.name}：本次戰鬥中無法被對手阻擋！`, 'effect');
    didSomething = true;
  }

  return didSomething;
}

function pickOpponentUnit(
  opp: GameState['players'][0],
  preferredUid: string | undefined,
  colors: CardColor[],
  catalog: CardCatalog
): FieldUnit | undefined {
  const legal = opp.field.filter((u) => !hasArmorAgainst(u, colors, catalog));
  if (preferredUid) {
    const found = legal.find((u) => u.uid === preferredUid);
    if (found) return found;
  }
  return legal[0];
}

function selectTargets(
  candidates: FieldUnit[],
  preferredUid: string | undefined,
  count: number
): FieldUnit[] {
  if (candidates.length === 0) return [];
  const ordered = [...candidates];
  if (preferredUid) {
    const idx = ordered.findIndex((u) => u.uid === preferredUid);
    if (idx > 0) {
      const [item] = ordered.splice(idx, 1);
      ordered.unshift(item);
    }
  }
  return ordered.slice(0, count);
}

/**
 * 觸發靈魂卡或合體卡的「召喚時」效果
 */
export function triggerOnSummonEffects(ctx: EffectContext): void {
  const lv = ctx.sourceUnit ? getUnitLevel(ctx.sourceUnit, ctx.catalog) : 1;
  const lines = getMatchingEffectLines(ctx.sourceCard, lv, [
    /召喚時/,
    /このスピリットの召喚時/,
    /このブレイヴの召喚時/,
  ]);
  for (const line of lines) {
    executeParsedEffectText(line, ctx);
  }
}

/**
 * 觸發攻擊時效果 ＋ 星座編關鍵字（【激突】【粉砕】【呪擊】【暴風】【強襲】）
 */
export function triggerOnAttackEffects(
  ctx: EffectContext,
  useAssaultNexusUid?: string
): void {
  const unit = ctx.sourceUnit;
  if (!unit) return;
  const { state, catalog, playerIndex } = ctx;
  const oppIndex: PlayerIndex = playerIndex === 0 ? 1 : 0;
  const self = state.players[playerIndex];
  const card = catalog[unit.cardId];
  if (!card) return;

  const lv = getUnitLevel(unit, catalog);
  const keywords = getUnitKeywords(unit, catalog);

  // 【激突】強制防禦方在有回復狀態靈魂卡時必須阻擋
  if (keywords.includes('激突')) {
    state.battle.clashActive = true;
    ctx.log(`【激突】${card.name} 發動激突！對手若有回復狀態靈魂卡必須進行阻擋！`, 'battle');
  }

  // 【呪擊】被阻擋時，戰鬥結算破壞阻擋靈魂卡
  if (keywords.includes('呪擊')) {
    state.battle.curseActive = true;
    ctx.log(`【呪擊】${card.name} 的呪擊準備就緒！若被阻擋將同時破壞阻擋者。`, 'battle');
  }

  // 【暴風：X】被阻擋時使對手 X 體疲勞
  const allText = [
    ...card.effectsJa,
    ...(unit.brave ? catalog[unit.brave.cardId]?.effectsJa ?? [] : []),
  ].join('\n');
  const windMatch = allText.match(/【暴風：(\d+)】/);
  if (windMatch) {
    state.battle.windstormCount = Number(windMatch[1]);
  }

  // 【粉砕】攻擊時依自身 Lv 破棄對手牌組上方卡
  if (keywords.includes('粉砕')) {
    ctx.millCards(oppIndex, lv);
    ctx.log(`【粉砕】${card.name}（Lv${lv}）破棄對手牌組上方 ${lv} 張卡！`, 'battle');
  }

  // 【強襲：X】攻擊時可疲勞己方核心卡回復自身
  const assaultMatch = allText.match(/【強襲：(\d+)】/);
  if (assaultMatch) {
    const maxTimes = Number(assaultMatch[1]);
    if (unit.assaultUsedThisTurn < maxTimes) {
      const nex = useAssaultNexusUid
        ? self.nexuses.find((n) => n.uid === useAssaultNexusUid && !n.exhausted)
        : self.nexuses.find((n) => !n.exhausted);
      if (nex) {
        nex.exhausted = true;
        unit.exhausted = false;
        unit.assaultUsedThisTurn += 1;
        ctx.log(
          `【強襲】${card.name} 疲勞核心卡「${catalog[nex.cardId]?.name}」並回復自身（${unit.assaultUsedThisTurn}/${maxTimes}）！`,
          'battle'
        );
      }
    }
  }

  // 靈魂卡自身『攻擊時』效果
  const lines = getMatchingEffectLines(card, lv, [/アタック時/]);
  for (const line of lines) {
    executeParsedEffectText(line, ctx);
  }

  // 合體卡『合體攻擊時 / 攻擊時』效果
  if (unit.brave) {
    const bCard = catalog[unit.brave.cardId];
    if (bCard) {
      const bLines = getMatchingEffectLines(bCard, 1, [/アタック時/], true);
      for (const line of bLines) {
        executeParsedEffectText(line, { ...ctx, sourceCard: bCard });
      }
    }
  }
}

/**
 * 觸發阻擋時效果 ＋ 【暴風】結算
 */
export function triggerOnBlockEffects(ctx: EffectContext): void {
  const unit = ctx.sourceUnit;
  if (!unit) return;
  const { state, catalog } = ctx;
  const card = catalog[unit.cardId];
  if (!card) return;
  const lv = getUnitLevel(unit, catalog);

  // 處理攻擊方的【暴風：X】
  if (state.battle.windstormCount > 0) {
    const def = state.players[ctx.playerIndex];
    const atkUnit = state.players[ctx.playerIndex === 0 ? 1 : 0].field.find(
      (u) => u.uid === state.battle.attackerUid
    );
    const atkColors: CardColor[] = atkUnit ? catalog[atkUnit.cardId]?.colors ?? ['green'] : ['green'];
    const targets = def.field.filter(
      (u) => !u.exhausted && !hasArmorAgainst(u, atkColors, catalog)
    );
    const toExhaust = targets.slice(0, state.battle.windstormCount);
    for (const t of toExhaust) {
      t.exhausted = true;
      ctx.log(`【暴風】對手「${catalog[t.cardId]?.name}」因暴風進入疲勞狀態！`, 'battle');
    }
  }

  const lines = getMatchingEffectLines(card, lv, [/ブロック時/]);
  for (const line of lines) {
    executeParsedEffectText(line, ctx);
  }

  if (unit.brave) {
    const bCard = catalog[unit.brave.cardId];
    if (bCard) {
      const bLines = getMatchingEffectLines(bCard, 1, [/ブロック時/], true);
      for (const line of bLines) {
        executeParsedEffectText(line, { ...ctx, sourceCard: bCard });
      }
    }
  }
}

/**
 * 觸發破壞時效果
 */
export function triggerOnDestructionEffects(ctx: EffectContext): void {
  const unit = ctx.sourceUnit;
  if (!unit) return;
  const card = ctx.catalog[unit.cardId];
  if (!card) return;
  const lv = Math.max(1, getUnitLevel(unit, ctx.catalog));
  const lines = getMatchingEffectLines(card, lv, [/破壊時/]);
  for (const line of lines) {
    executeParsedEffectText(line, ctx);
  }
}

/**
 * 判斷魔法卡是否具備主要效果或靈動效果
 */
export function getMagicTimings(card: CardData): { hasMain: boolean; hasFlash: boolean } {
  const joined = [...card.effectsJa, ...card.effects].join('\n');
  const hasMain = /[\[［]メイン[\]］]|[\[［]主要[\]］]/.test(joined);
  const hasFlash = /[\[［]フラッシュ[\]］]|[\[［]靈動[\]］]/.test(joined);
  return { hasMain, hasFlash: hasFlash || !hasMain };
}

/**
 * 執行魔法卡之主要或靈動效果
 */
export function executeMagicCard(
  timing: 'main' | 'flash',
  ctx: EffectContext
): boolean {
  const lines = ctx.sourceCard.effectsJa.length > 0 ? ctx.sourceCard.effectsJa : ctx.sourceCard.effects;
  const pattern =
    timing === 'main'
      ? /[\[［](?:メイン|主要)[\]］]/
      : /[\[［](?:フラッシュ|靈動)[\]］]/;

  let ran = false;
  for (const line of lines) {
    if (pattern.test(line)) {
      if (executeParsedEffectText(line, ctx)) ran = true;
    }
  }
  if (!ran && lines.length > 0) {
    for (const line of lines) {
      if (executeParsedEffectText(line, ctx)) ran = true;
    }
  }
  return ran;
}

/**
 * 檢查靈魂卡是否持有【聖命】且合體/自身達到需求 Lv
 */
export function hasHolyLife(unit: FieldUnit, catalog: CardCatalog): boolean {
  return getUnitKeywords(unit, catalog).includes('聖命');
}

/**
 * 檢查靈魂卡是否具備【覺醒】或【超覺醒】
 */
export function getAwakenType(
  unit: FieldUnit,
  catalog: CardCatalog
): 'super' | 'normal' | null {
  const kws = getUnitKeywords(unit, catalog);
  if (kws.includes('超覺醒')) return 'super';
  if (kws.includes('覺醒')) return 'normal';
  return null;
}

/**
 * 檢查手牌中是否為【神速】靈魂卡
 */
export function isSwiftCard(card: CardData): boolean {
  return card.category === 'spirit' && card.keywords.includes('神速');
}

export function getUnitEffectiveSummary(unit: FieldUnit, catalog: CardCatalog) {
  return {
    lv: getUnitLevel(unit, catalog),
    bp: getUnitBP(unit, catalog),
    cost: getUnitCost(unit, catalog),
    keywords: getUnitKeywords(unit, catalog),
  };
}
