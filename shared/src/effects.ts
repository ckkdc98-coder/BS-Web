import {
  CardColor,
  CardData,
  FieldUnit,
  GameState,
  PlayerIndex,
} from './types.js';
import {
  CardCatalog,
  EffectClause,
  getActiveNexusClauses,
  getActiveUnitClauses,
  getUnitBP,
  getUnitCost,
  getUnitKeywords,
  getUnitLevel,
  hasArmorAgainst,
  hasCoreRemovalImmunity,
  parseCardClauses,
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
  drawCards: (pIdx: PlayerIndex, count: number) => number;
  millCards: (pIdx: PlayerIndex, count: number) => number;
  destroyUnit: (ownerIdx: PlayerIndex, uid: string, reason: string, byBattleBp?: boolean) => void;
  destroyNexus: (ownerIdx: PlayerIndex, uid: string, reason: string) => void;
  bounceUnit: (ownerIdx: PlayerIndex, uid: string, dest?: 'hand' | 'deck_top' | 'deck_bottom') => void;
  checkAnnihilation: (pIdx: PlayerIndex) => void;
  checkWinner: () => boolean;
}

function getEffectiveBp(unit: FieldUnit, state: GameState, catalog: CardCatalog): number {
  return getUnitBP(unit, catalog, state.players[unit.owner], {
    activePlayer: state.activePlayer,
    phase: state.phase,
  });
}

function pickOpponentUnit(
  opp: GameState['players'][0],
  preferredUid: string | undefined,
  colors: CardColor[],
  catalog: CardCatalog,
  predicate?: (u: FieldUnit) => boolean
): FieldUnit | undefined {
  const legal = opp.field.filter(
    (u) => !hasArmorAgainst(u, colors, catalog) && (!predicate || predicate(u))
  );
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
 * 根據效果條款自動解析並執行 BS01–BS13 全系列標準效果句型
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

  // 1. 抽牌（支援「ドローする」「ドローし、」「ドローできる」與隨後棄牌）
  const drawMatch =
    text.match(/デッキから(\d+)枚ドロー/) ||
    text.match(/(\d+)枚ドロー/) ||
    text.match(/抽\s*(\d+)\s*張/);
  if (drawMatch && !/相手のデッキから/.test(text)) {
    const n = Math.min(6, Number(drawMatch[1]));
    const actual = ctx.drawCards(playerIndex, n);
    ctx.log(`【效果】${sourceCard.name}：從牌組抽了 ${actual} 張牌。`, 'effect');
    didSomething = true;

    // 隨後棄牌：「その後、自分は手札X枚を破棄する」
    const discardAfter = text.match(/その後、(?:自分は)?手札(\d+)枚を破棄/);
    if (discardAfter && self.hand.length > 0) {
      const dCount = Math.min(Number(discardAfter[1]), self.hand.length);
      for (let i = 0; i < dCount; i++) {
        // 棄置費用最高或最後一張手牌
        const dropped = self.hand.pop();
        if (dropped) self.trash.unshift(dropped);
      }
      ctx.log(`【效果】${sourceCard.name}：依後續效果棄置了 ${dCount} 張手牌。`, 'effect');
    }
  }

  // 2. 公開牌組上方 X 張並檢索加入手牌（或免費召喚）
  const openMatch = text.match(/自分のデッキを上から(\d+)枚オープン/);
  if (openMatch && self.deck.length > 0) {
    const n = Math.min(Number(openMatch[1]), self.deck.length);
    const revealed = self.deck.splice(0, n);
    const wantBrave = /ブレイヴ/.test(text);
    const wantNexus = /ネクサス/.test(text);
    const wantMagic = /マジック/.test(text);
    const wantSpirit = /スピリット/.test(text);
    const sysTargets = [...text.matchAll(/「([^」]+)」/g)].map((m) => m[1]);
    const freeSummon = /コストを支払わずに召喚/.test(text);
    const restToBottom = /デッキの下に戻す/.test(text);

    const addedNames: string[] = [];
    const leftover = [];

    for (const inst of revealed) {
      const c = catalog[inst.cardId];
      if (!c) {
        leftover.push(inst);
        continue;
      }
      let matches = false;
      if (wantBrave && c.category === 'brave') matches = true;
      else if (wantNexus && c.category === 'nexus') matches = true;
      else if (wantMagic && c.category === 'magic') matches = true;
      else if (wantSpirit && c.category === 'spirit') {
        if (sysTargets.length > 0 && text.includes('系統')) {
          matches = sysTargets.some((s) => c.systemsJa.includes(s) || c.systems.includes(s));
        } else {
          matches = true;
        }
      } else if (!wantBrave && !wantNexus && !wantMagic && !wantSpirit) {
        matches = true;
      }

      if (matches && addedNames.length < (text.includes('すべて') ? 9 : 1)) {
        if (freeSummon && (c.category === 'brave' || c.category === 'spirit') && self.reserve >= (c.levels[0]?.core ?? 1)) {
          const lv1 = c.levels[0]?.core ?? 1;
          const moveSoul = self.reserveHasSoulCore && self.reserve === lv1;
          self.reserve -= lv1;
          if (moveSoul) self.reserveHasSoulCore = false;
          self.field.push({
            uid: inst.uid,
            cardId: inst.cardId,
            owner: playerIndex,
            cores: lv1,
            hasSoulCore: moveSoul,
            exhausted: false,
            brave: null,
            tempBpTurn: 0,
            tempBpBattle: 0,
            tempSymbolsTurn: 0,
            tempKeywordsTurn: [],
            assaultUsedThisTurn: 0,
            cannotBeBlockedBattle: false,
          });
          addedNames.push(`${c.name}(免費召喚)`);
        } else {
          self.hand.push(inst);
          addedNames.push(c.name);
        }
      } else {
        leftover.push(inst);
      }
    }

    for (const inst of leftover) {
      if (restToBottom) self.deck.push(inst);
      else self.trash.unshift(inst);
    }

    ctx.log(
      `【效果】${sourceCard.name}：公開牌組上方 ${n} 張，${
        addedNames.length > 0 ? `取得「${addedNames.join('、')}」` : '無符合條件卡牌'
      }，其餘 ${leftover.length} 張移至${restToBottom ? '牌組底' : '廢棄區'}。`,
      'effect'
    );
    didSomething = true;
  }

  // 3. 增加能量（從空間置於預備區／生命值／此靈魂卡／廢棄區／己方靈魂卡）
  const coreGainMatch = text.match(
    /ボイドからコア(\d+)個を(?:自分の)?(リザーブ|ライフ|このスピリット|トラッシュ|スピリット1体)/
  );
  if (coreGainMatch) {
    const n = Math.min(5, Number(coreGainMatch[1]));
    const dest = coreGainMatch[2];
    if (dest === 'ライフ') {
      self.life += n;
      ctx.log(`【效果】${sourceCard.name}：從空間將 ${n} 個能量置於生命值（現為 ${self.life}）。`, 'effect');
    } else if (dest === 'トラッシュ') {
      self.trashCores += n;
      ctx.log(`【效果】${sourceCard.name}：從空間將 ${n} 個能量置於廢棄區。`, 'effect');
    } else if (dest === 'このスピリット' && ctx.sourceUnit) {
      ctx.sourceUnit.cores += n;
      ctx.log(`【效果】${sourceCard.name}：從空間將 ${n} 個能量置於自身。`, 'effect');
    } else if (dest === 'スピリット1体' && self.field.length > 0) {
      const target =
        self.field.find((u) => u.uid === ctx.targetUid) ?? ctx.sourceUnit ?? self.field[0];
      target.cores += n;
      ctx.log(`【效果】${sourceCard.name}：從空間將 ${n} 個能量置於「${catalog[target.cardId]?.name}」。`, 'effect');
    } else {
      self.reserve += n;
      ctx.log(`【效果】${sourceCard.name}：從空間將 ${n} 個能量置於預備區（現為 ${self.reserve}）。`, 'effect');
    }
    didSomething = true;
  }

  // 4. BP+ 增益（支援半全形 +／＋、自身、單體指定、全體己方）
  const bpPlusMatch = text.match(/BP[+＋](\d+)/);
  if (bpPlusMatch) {
    const amount = Number(bpPlusMatch[1]);
    const isAllSelf = /自分のスピリットすべて|所有己方靈魂卡/.test(text);
    const isBattleOnly = /このバトルの間|本次戰鬥期間/.test(text);
    const isSelfOnly = /このスピリット(?:を|のBP)/.test(text) && !/スピリット1体/.test(text);
    const targets: FieldUnit[] = [];

    if (isAllSelf) {
      targets.push(...self.field);
    } else if (isSelfOnly && ctx.sourceUnit) {
      targets.push(ctx.sourceUnit);
    } else if (ctx.targetUid && ctx.targetOwner === playerIndex) {
      const u = self.field.find((f) => f.uid === ctx.targetUid);
      if (u) targets.push(u);
    } else if (ctx.sourceUnit) {
      targets.push(ctx.sourceUnit);
    } else if (state.battle.attackerUid && self.field.some((f) => f.uid === state.battle.attackerUid)) {
      const atk = self.field.find((f) => f.uid === state.battle.attackerUid);
      if (atk) targets.push(atk);
    } else if (state.battle.blockerUid && self.field.some((f) => f.uid === state.battle.blockerUid)) {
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
        `【效果】${sourceCard.name}：${
          targets.length > 1 ? '全體己方靈魂卡' : catalog[targets[0].cardId]?.name ?? '目標'
        } BP +${amount}！`,
        'effect'
      );
      didSomething = true;
    }
  }

  // 5. BP- 弱化對手（黃／紫）
  const bpMinusMatch = text.match(/BP[-－](\d+)/);
  if (bpMinusMatch) {
    const amount = Number(bpMinusMatch[1]);
    const isAllOpp = /相手のスピリットすべて/.test(text);
    const targets = isAllOpp
      ? opp.field.filter((u) => !hasArmorAgainst(u, sourceCard.colors, catalog))
      : (() => {
          const t = pickOpponentUnit(opp, ctx.targetUid, sourceCard.colors, catalog);
          return t ? [t] : [];
        })();

    for (const target of targets) {
      target.tempBpTurn -= amount;
      ctx.log(
        `【效果】${sourceCard.name}：對手「${catalog[target.cardId]?.name}」BP -${amount}。`,
        'effect'
      );
      if (/BP0になったら破壊|BP0になった/.test(text) && getEffectiveBp(target, state, catalog) <= 0) {
        ctx.destroyUnit(oppIndex, target.uid, `${sourceCard.name} BP歸零破壞`);
      }
      didSomething = true;
    }
  }

  // 6a. BP 合計破壞（如 BS10-061：BP合計3000まで相手のスピリットを好きなだけ破壊する）
  const bpSumDestroy = text.match(/BP合計(\d+)まで相手のスピリットを好きなだけ破壊/);
  if (bpSumDestroy) {
    let budget = Number(bpSumDestroy[1]);
    const candidates = opp.field
      .filter((u) => !hasArmorAgainst(u, sourceCard.colors, catalog))
      .sort((a, b) => getEffectiveBp(a, state, catalog) - getEffectiveBp(b, state, catalog));
    const toDestroy: FieldUnit[] = [];
    for (const u of candidates) {
      const bp = getEffectiveBp(u, state, catalog);
      if (bp <= budget) {
        toDestroy.push(u);
        budget -= bp;
      }
    }
    for (const t of toDestroy) {
      ctx.destroyUnit(oppIndex, t.uid, sourceCard.name);
      didSomething = true;
    }
  }

  // 6b. 破壞 BP X 以下對手靈魂卡
  const destroyBpMatch = text.match(/BP(\d+)以下の(?:相手の)?スピリット(\d+体|すべて)を破壊/);
  if (destroyBpMatch) {
    const maxBp = Number(destroyBpMatch[1]);
    const isAll = destroyBpMatch[2] === 'すべて';
    const count = isAll ? 99 : Number(destroyBpMatch[2].replace(/\D/g, '') || '1');
    const candidates = opp.field.filter(
      (u) =>
        getEffectiveBp(u, state, catalog) <= maxBp &&
        !hasArmorAgainst(u, sourceCard.colors, catalog)
    );
    const chosen = selectTargets(candidates, ctx.targetUid, count);
    for (const t of chosen) {
      ctx.destroyUnit(oppIndex, t.uid, sourceCard.name);
      didSomething = true;
    }
  }

  // 6c. 破壞費用 X 以下（含疲勞限定）對手靈魂卡
  const destroyCostMatch =
    text.match(/(疲労状態の)?コスト(\d+)以下の相手のスピリット(\d+体|すべて)を破壊/) ||
    text.match(/相手の(疲労状態の)?コスト(\d+)以下のスピリット(\d+体|すべて)を破壊/);
  if (destroyCostMatch) {
    const needExhausted = Boolean(destroyCostMatch[1]);
    const maxCost = Number(destroyCostMatch[2]);
    const isAll = destroyCostMatch[3] === 'すべて';
    const count = isAll ? 99 : Number(destroyCostMatch[3].replace(/\D/g, '') || '1');
    const candidates = opp.field.filter(
      (u) =>
        getUnitCost(u, catalog) <= maxCost &&
        (!needExhausted || u.exhausted) &&
        !hasArmorAgainst(u, sourceCard.colors, catalog)
    );
    const chosen = selectTargets(candidates, ctx.targetUid, count);
    for (const t of chosen) {
      ctx.destroyUnit(oppIndex, t.uid, sourceCard.name);
      didSomething = true;
    }
  }

  // 6d. 破壞疲勞狀態對手靈魂卡（不限費用）
  const destroyExhausted = text.match(/疲労状態の相手のスピリット(\d+体|すべて)を破壊/);
  if (destroyExhausted && !destroyCostMatch) {
    const isAll = destroyExhausted[1] === 'すべて';
    const count = isAll ? 99 : Number(destroyExhausted[1].replace(/\D/g, '') || '1');
    const candidates = opp.field.filter(
      (u) => u.exhausted && !hasArmorAgainst(u, sourceCard.colors, catalog)
    );
    const chosen = selectTargets(candidates, ctx.targetUid, count);
    for (const t of chosen) {
      ctx.destroyUnit(oppIndex, t.uid, sourceCard.name);
      didSomething = true;
    }
  }

  // 6e. 破壞對手核心卡（如 SD03-011、BS10-062！）
  const destroyNexusMatch = text.match(/相手のネクサス(\d+つ|すべて)を破壊/);
  if (destroyNexusMatch && opp.nexuses.length > 0) {
    const isAll = destroyNexusMatch[1] === 'すべて';
    const count = isAll ? opp.nexuses.length : Number(destroyNexusMatch[1].replace(/\D/g, '') || '1');
    const targets = opp.nexuses.slice(0, count);
    for (const n of targets) {
      ctx.destroyNexus(oppIndex, n.uid, sourceCard.name);
      didSomething = true;
    }
  }

  // 6f. 無條件指定破壞對手靈魂卡（如「相手のスピリット1体を破壊する」）
  const destroyPlain = text.match(/(?:^|[、。』\s])相手のスピリット(\d+)体を破壊/);
  if (destroyPlain && !destroyBpMatch && !destroyCostMatch && !destroyExhausted) {
    const count = Number(destroyPlain[1]);
    const candidates = opp.field.filter((u) => !hasArmorAgainst(u, sourceCard.colors, catalog));
    const chosen = selectTargets(candidates, ctx.targetUid, count);
    for (const t of chosen) {
      ctx.destroyUnit(oppIndex, t.uid, sourceCard.name);
      didSomething = true;
    }
  }

  // 7. 紫屬性：移除對手靈魂卡上的能量至預備區／廢棄區／空間（修正漏掉「上」字的重大 Bug！）
  const coreRemoveMatch = text.match(
    /相手のスピリット(1体|すべて)?(?:上)?(?:の|から)コア(\d+)個(?:ずつ)?を相手の(リザーブ|トラッシュ|ボイド)に置く/
  );
  if (coreRemoveMatch) {
    const isAll = coreRemoveMatch[1] === 'すべて';
    const n = Number(coreRemoveMatch[2]);
    const dest = coreRemoveMatch[3];
    const candidates = opp.field.filter(
      (u) =>
        u.cores > 0 &&
        !hasArmorAgainst(u, sourceCard.colors, catalog) &&
        !hasCoreRemovalImmunity(u, catalog)
    );
    const chosen = isAll ? candidates : selectTargets(candidates, ctx.targetUid, 1);
    for (const target of chosen) {
      const removed = Math.min(n, target.cores);
      if (removed <= 0) continue;
      const takeSoul = target.hasSoulCore && removed === target.cores;
      target.cores -= removed;
      if (takeSoul) target.hasSoulCore = false;
      if (dest === 'トラッシュ') {
        opp.trashCores += removed;
        if (takeSoul) opp.trashHasSoulCore = true;
      } else if (dest === 'リザーブ') {
        opp.reserve += removed;
        if (takeSoul) opp.reserveHasSoulCore = true;
      }
      ctx.log(
        `【效果】${sourceCard.name}：移除對手「${catalog[target.cardId]?.name}」的 ${removed} 個能量至${
          dest === 'トラッシュ' ? '廢棄區' : dest === 'ボイド' ? '空間' : '預備區'
        }。`,
        'effect'
      );
      didSomething = true;
    }
    if (chosen.length > 0) ctx.checkAnnihilation(oppIndex);
  }

  // 7b. 直接削減對手生命值（Burn）
  const lifeBurnMatch = text.match(
    /相手のライフのコア(\d+)個を相手の(リザーブ|トラッシュ|ボイド)に置く/
  );
  if (lifeBurnMatch && opp.life > 0) {
    const n = Math.min(Number(lifeBurnMatch[1]), opp.life);
    const dest = lifeBurnMatch[2];
    const takeSoul = opp.lifeHasSoulCore && n === opp.life;
    opp.life -= n;
    if (takeSoul) opp.lifeHasSoulCore = false;
    if (dest === 'リザーブ') {
      opp.reserve += n;
      if (takeSoul) opp.reserveHasSoulCore = true;
    } else if (dest === 'トラッシュ') {
      opp.trashCores += n;
      if (takeSoul) opp.trashHasSoulCore = true;
    }
    ctx.log(
      `【效果】${sourceCard.name}：直接削減對手 ${n} 點生命值（對手剩餘生命：${opp.life}）！`,
      'effect'
    );
    ctx.checkWinner();
    didSomething = true;
  }

  // 8. 綠屬性：使對手靈魂卡疲勞（單體／複數／全體）
  const exhaustMatch = text.match(/相手のスピリット(\d+体|すべて)を疲労させ/);
  if (exhaustMatch) {
    const isAll = exhaustMatch[1] === 'すべて';
    const count = isAll ? 99 : Number(exhaustMatch[1].replace(/\D/g, '') || '1');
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
  if (
    /自分のスピリット(?:\d+体|すべて)を回復させ|このスピリットは回復する|このスピリットを回復させ/.test(
      text
    )
  ) {
    if (/すべてを回復/.test(text)) {
      for (const u of self.field) u.exhausted = false;
      ctx.log(`【效果】${sourceCard.name}：所有己方靈魂卡回復！`, 'effect');
      didSomething = true;
    } else if (ctx.sourceUnit && /このスピリット(?:は|を)回復/.test(text)) {
      ctx.sourceUnit.exhausted = false;
      ctx.log(`【效果】${sourceCard.name}：自身回復！`, 'effect');
      didSomething = true;
    } else {
      const m = text.match(/自分のスピリット(\d+)体を回復/);
      const count = Number(m?.[1] ?? 1);
      const candidates = self.field.filter((u) => u.exhausted);
      const chosen = selectTargets(candidates, ctx.targetUid, count);
      for (const target of chosen) {
        target.exhausted = false;
        ctx.log(`【效果】${sourceCard.name}：使「${catalog[target.cardId]?.name}」回復！`, 'effect');
        didSomething = true;
      }
    }
  }

  // 10. 白屬性：返回手牌／牌組頂／牌組底
  const bounceMatch = text.match(
    /相手のスピリット(\d+体|すべて)を(手札|デッキの下|デッキの上)に戻す/
  );
  if (bounceMatch) {
    const isAll = bounceMatch[1] === 'すべて';
    const count = isAll ? 99 : Number(bounceMatch[1].replace(/\D/g, '') || '1');
    const dest =
      bounceMatch[2] === 'デッキの下'
        ? 'deck_bottom'
        : bounceMatch[2] === 'デッキの上'
          ? 'deck_top'
          : 'hand';
    const candidates = opp.field.filter(
      (u) => !hasArmorAgainst(u, sourceCard.colors, catalog)
    );
    const chosen = selectTargets(candidates, ctx.targetUid, count);
    for (const t of chosen) {
      ctx.bounceUnit(oppIndex, t.uid, dest);
      didSomething = true;
    }
  }

  // 11. 廢棄區回收（紫／黃）
  const recoverMatch = text.match(
    /自分のトラッシュにある.*カード(\d+)枚を手札に戻す/
  );
  if (recoverMatch && self.trash.length > 0) {
    const want = Number(recoverMatch[1]);
    const wantMagic = /マジックカード/.test(text);
    const wantSpirit = /スピリットカード/.test(text);
    let recovered = 0;
    for (let i = 0; i < self.trash.length && recovered < want; ) {
      const c = catalog[self.trash[i].cardId];
      const ok =
        (!wantMagic && !wantSpirit) ||
        (wantMagic && c?.category === 'magic') ||
        (wantSpirit && c?.category === 'spirit');
      if (ok && self.trash[i].cardId !== sourceCard.id) {
        const [inst] = self.trash.splice(i, 1);
        self.hand.push(inst);
        ctx.log(`【效果】${sourceCard.name}：從廢棄區回收「${c?.name}」至手牌！`, 'effect');
        recovered += 1;
        didSomething = true;
      } else {
        i += 1;
      }
    }
  }

  // 12. 藍屬性：破棄對手牌組上方 X 張卡
  const millMatch = text.match(/相手のデッキを上から(\d+)枚破棄/);
  if (millMatch) {
    const n = Number(millMatch[1]);
    const actual = ctx.millCards(oppIndex, n);
    ctx.log(`【效果】${sourceCard.name}：破棄對手牌組上方 ${actual} 張卡！`, 'effect');
    didSomething = true;
  }

  // 13. 追加標誌（本回合）
  if (/シンボルを1つ追加/.test(text) && ctx.sourceUnit) {
    ctx.sourceUnit.tempSymbolsTurn += 1;
    ctx.log(`【效果】${sourceCard.name}：本回合追加 1 個標誌！`, 'effect');
    didSomething = true;
  }

  // 14. 結束攻擊階段 / 生命值不減少 / 封鎖對手魔法 / 無法被阻擋
  if (/アタックステップを終了する/.test(text)) {
    state.battle.endAttackStepPending = true;
    ctx.log(`【效果】${sourceCard.name}：本次戰鬥結束後將強制結束攻擊階段！`, 'effect');
    didSomething = true;
  }
  if (/自分のライフは減らない|ライフは減らない|ライフは減らされない/.test(text)) {
    state.battle.preventLifeDamage = true;
    ctx.log(`【效果】${sourceCard.name}：本次戰鬥中防禦方生命值不會減少！`, 'effect');
    didSomething = true;
  }
  if (/相手はマジックカードを使用できない/.test(text)) {
    state.battle.defenderMagicLocked = true;
    ctx.log(`【效果】${sourceCard.name}：本次戰鬥期間對手無法使用魔法卡！`, 'effect');
    didSomething = true;
  }
  const unblockBpMatch = text.match(/BP(\d+)以下の(?:相手の)?スピリット(?:に|から)はブロックされない/);
  if (unblockBpMatch) {
    state.battle.unblockableMaxBp = Math.max(
      state.battle.unblockableMaxBp ?? 0,
      Number(unblockBpMatch[1])
    );
    ctx.log(
      `【效果】${sourceCard.name}：本次戰鬥中無法被 BP ${unblockBpMatch[1]} 以下的對手靈魂卡阻擋！`,
      'effect'
    );
    didSomething = true;
  } else if (/ブロックされない/.test(text) && ctx.sourceUnit) {
    ctx.sourceUnit.cannotBeBlockedBattle = true;
    ctx.log(`【效果】${sourceCard.name}：本次戰鬥中無法被對手阻擋！`, 'effect');
    didSomething = true;
  }

  return didSomething;
}

/**
 * 觸發靈魂卡或合體卡的「召喚時」效果
 */
export function triggerOnSummonEffects(ctx: EffectContext): void {
  const unit = ctx.sourceUnit;
  const lv = unit ? getUnitLevel(unit, ctx.catalog) : 1;
  const clauses = parseCardClauses(ctx.sourceCard);
  for (const clause of clauses) {
    if (clause.requiresBrave) continue;
    if (ctx.sourceCard.category === 'spirit' && clause.levels && !clause.levels.includes(lv)) {
      continue;
    }
    if (clause.timingTags.some((t) => /召喚時/.test(t))) {
      executeParsedEffectText(clause.body, ctx);
    }
  }
}

/**
 * 觸發核心卡「配置時」效果
 */
export function triggerOnDeployNexusEffects(ctx: EffectContext): void {
  for (const clause of parseCardClauses(ctx.sourceCard)) {
    if (clause.timingTags.some((t) => /配置時/.test(t))) {
      executeParsedEffectText(clause.body, ctx);
    }
  }
}

/**
 * 觸發開始階段／抽牌階段／結束階段的場地靈魂卡與核心卡效果
 */
export function triggerStepEffects(
  state: GameState,
  activePlayer: PlayerIndex,
  step: 'start' | 'draw' | 'end',
  catalog: CardCatalog,
  makeCtx: (pIdx: PlayerIndex, card: CardData, unit?: FieldUnit) => EffectContext
): void {
  const stepMap = {
    start: { own: '自分のスタートステップ', opp: '相手のスタートステップ' },
    draw: { own: '自分のドローステップ', opp: '相手のドローステップ' },
    end: { own: '自分のエンドステップ', opp: '相手のエンドステップ' },
  }[step];

  for (const pIdx of [activePlayer, (activePlayer === 0 ? 1 : 0)] as PlayerIndex[]) {
    const p = state.players[pIdx];
    const tagNeeded = pIdx === activePlayer ? stepMap.own : stepMap.opp;

    for (const u of [...p.field]) {
      for (const { clause, sourceCard } of getActiveUnitClauses(u, catalog)) {
        if (clause.timingTags.some((t) => t.includes(tagNeeded))) {
          executeParsedEffectText(clause.body, makeCtx(pIdx, sourceCard, u));
        }
      }
    }
    for (const n of [...p.nexuses]) {
      for (const { clause, sourceCard } of getActiveNexusClauses(n, catalog)) {
        if (clause.timingTags.some((t) => t.includes(tagNeeded))) {
          executeParsedEffectText(clause.body, makeCtx(pIdx, sourceCard));
        }
      }
    }
  }
}

/**
 * 觸發對手靈魂卡被破壞時的己方場地連動效果（如 BS10-081 灼熱之谷：每破壞 1 體對手靈魂卡抽 1 張！）
 */
export function triggerOnOpponentSpiritDestroyed(
  state: GameState,
  beneficiaryIdx: PlayerIndex,
  catalog: CardCatalog,
  makeCtx: (pIdx: PlayerIndex, card: CardData, unit?: FieldUnit) => EffectContext
): void {
  const p = state.players[beneficiaryIdx];
  const inAttack = state.phase === 'attack';

  const checkClause = (clause: EffectClause, sourceCard: CardData, unit?: FieldUnit) => {
    if (!/相手のスピリットを破壊したとき/.test(clause.body)) return;
    if (clause.timingTags.some((t) => /アタックステップ/.test(t)) && !inAttack) return;
    if (
      clause.timingTags.some((t) => t.includes('自分のアタックステップ')) &&
      state.activePlayer !== beneficiaryIdx
    ) {
      return;
    }
    executeParsedEffectText(clause.body, makeCtx(beneficiaryIdx, sourceCard, unit));
  };

  for (const n of p.nexuses) {
    for (const { clause, sourceCard } of getActiveNexusClauses(n, catalog)) {
      checkClause(clause, sourceCard);
    }
  }
  for (const u of p.field) {
    for (const { clause, sourceCard } of getActiveUnitClauses(u, catalog)) {
      checkClause(clause, sourceCard, u);
    }
  }
}

/**
 * 觸發「BP 比較僅破壞對手靈魂卡時」之戰勝連動（如回復自身／抽牌等）
 */
export function triggerOnBattleWinDestroy(
  unit: FieldUnit,
  ctx: EffectContext
): void {
  for (const { clause, sourceCard } of getActiveUnitClauses(unit, ctx.catalog)) {
    if (/BPを比べ相手のスピリットだけを破壊したとき/.test(clause.body)) {
      executeParsedEffectText(clause.body, { ...ctx, sourceCard, sourceUnit: unit });
    }
  }
}

/**
 * 觸發攻擊時效果 ＋ 星座編關鍵字（【激突】【粉砕】【呪擊】【暴風】【強襲】【光芒】）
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
  const keywords = getUnitKeywords(unit, catalog, self);
  const activeClauses = getActiveUnitClauses(unit, catalog);
  const activeText = activeClauses.map((x) => x.clause.body).join('\n');

  // 【激突】（僅於目前 Lv 生效時發動！）
  if (keywords.includes('激突')) {
    state.battle.clashActive = true;
    ctx.log(`【激突】${card.name} 發動激突！對手若有回復狀態靈魂卡必須進行阻擋！`, 'battle');
  }

  // 【呪擊】
  if (keywords.includes('呪擊')) {
    state.battle.curseActive = true;
    ctx.log(`【呪擊】${card.name} 的呪擊準備就緒！若被阻擋將同時破壞阻擋者。`, 'battle');
  }

  // 【光芒】（黃屬性：戰鬥結束時，本場戰鬥使用過的魔法卡全數返回手牌！）
  if (keywords.includes('光芒')) {
    state.battle.radianceActive = true;
    ctx.log(`【光芒】${card.name} 發動光芒！本次戰鬥使用的魔法卡將於戰鬥結束時返回手牌！`, 'battle');
  }

  // 【暴風：X】
  const windMatch = activeText.match(/【暴風：(\d+)】/);
  if (windMatch) {
    state.battle.windstormCount = Number(windMatch[1]);
  }

  // 【粉砕】
  if (keywords.includes('粉砕')) {
    const milled = ctx.millCards(oppIndex, lv);
    ctx.log(`【粉砕】${card.name}（Lv${lv}）破棄對手牌組上方 ${milled} 張卡！`, 'battle');
  }

  // 【強襲：X】
  const assaultMatch = activeText.match(/【強襲：(\d+)】/);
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

  // 逐條結算目前 Lv 生效的『攻擊時』『合體攻擊時』『戰鬥時』效果
  for (const { clause, sourceCard } of activeClauses) {
    if (clause.timingTags.some((t) => /アタック時|バトル時/.test(t))) {
      executeParsedEffectText(clause.body, { ...ctx, sourceCard });
    }
  }
}

/**
 * 觸發阻擋時效果（含『阻擋時』『戰鬥時』）＋ 攻擊方【暴風】結算
 */
export function triggerOnBlockEffects(ctx: EffectContext): void {
  const unit = ctx.sourceUnit;
  if (!unit) return;
  const { state, catalog } = ctx;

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

  for (const { clause, sourceCard } of getActiveUnitClauses(unit, catalog)) {
    if (clause.timingTags.some((t) => /ブロック時|バトル時/.test(t))) {
      executeParsedEffectText(clause.body, { ...ctx, sourceCard });
    }
  }
}

/**
 * 觸發破壞時效果
 */
export function triggerOnDestructionEffects(ctx: EffectContext): void {
  const unit = ctx.sourceUnit;
  if (!unit) return;
  for (const { clause, sourceCard } of getActiveUnitClauses(unit, ctx.catalog)) {
    if (clause.timingTags.some((t) => /破壊時/.test(t))) {
      executeParsedEffectText(clause.body, { ...ctx, sourceCard });
    }
  }
}

/**
 * 判斷魔法卡是否具備主要效果或靈動效果
 */
export function getMagicTimings(card: CardData): { hasMain: boolean; hasFlash: boolean } {
  const joined = [...card.effectsJa, ...card.effects].join('\n');
  const hasMain = /[\[［](?:メイン|主要)[\]］]/.test(joined);
  const hasFlash = /[\[［](?:フラッシュ|靈動)[\]］]/.test(joined);
  return { hasMain, hasFlash: hasFlash || !hasMain };
}

/**
 * 執行魔法卡之主要或靈動效果（精確區分同一張魔法卡上的 [メイン] 與 [フラッシュ] 段落！）
 */
export function executeMagicCard(
  timing: 'main' | 'flash',
  ctx: EffectContext
): boolean {
  const clauses = parseCardClauses(ctx.sourceCard);
  const targetClauses = clauses.filter((cl) => (timing === 'main' ? cl.isMain : cl.isFlash));

  let ran = false;
  for (const cl of targetClauses) {
    if (executeParsedEffectText(cl.body, ctx)) ran = true;
  }
  if (!ran && targetClauses.length === 0) {
    for (const cl of clauses) {
      if (executeParsedEffectText(cl.body, ctx)) ran = true;
    }
  }
  return ran;
}

/**
 * 檢查靈魂卡目前 Lv 是否持有【聖命】
 */
export function hasHolyLife(
  unit: FieldUnit,
  catalog: CardCatalog,
  ownerState?: GameState['players'][0]
): boolean {
  return getUnitKeywords(unit, catalog, ownerState).includes('聖命');
}

/**
 * 檢查靈魂卡目前 Lv 是否具備【覺醒】或【超覺醒】（含核心卡賦予之【覺醒】！）
 */
export function getAwakenType(
  unit: FieldUnit,
  catalog: CardCatalog,
  ownerState?: Pick<GameState['players'][0], 'field' | 'nexuses'>
): 'super' | 'normal' | null {
  const kws = getUnitKeywords(unit, catalog, ownerState);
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

/**
 * 解析廢棄區卡牌的【不死：コストX(/Y)】條件
 */
export function getUndyingTriggerCosts(card: CardData): number[] {
  const joined = card.effectsJa.join('\n');
  const m = joined.match(/【不死：コスト([\d/・]+)】/);
  if (!m) return [];
  return m[1]
    .split(/[/・]/)
    .map((s) => Number(s))
    .filter((n) => !Number.isNaN(n));
}
