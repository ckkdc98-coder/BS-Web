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
  getAttachedBraves,
  getUnitBP,
  getUnitColors,
  getUnitCost,
  getUnitKeywords,
  getUnitLevel,
  hasArmorAgainst,
  hasCoreRemovalImmunity,
  parseAscensionRequirement,
  parseCardClauses,
  setAttachedBraves,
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
  endBattleImmediate?: () => void;
}

function getEffectiveBp(unit: FieldUnit, state: GameState, catalog: CardCatalog): number {
  return getUnitBP(unit, catalog, state.players[unit.owner], {
    activePlayer: state.activePlayer,
    phase: state.phase,
  });
}

function getEffectColors(ctx: EffectContext): CardColor[] {
  if (ctx.sourceUnit) {
    return getUnitColors(ctx.sourceUnit, ctx.catalog);
  }
  return ctx.sourceCard.colors;
}

function pickOpponentUnit(
  opp: GameState['players'][0],
  preferredUid: string | undefined,
  colors: CardColor[],
  catalog: CardCatalog,
  predicate?: (u: FieldUnit) => boolean
): FieldUnit | undefined {
  const legal = opp.field.filter(
    (u) => !hasArmorAgainst(u, colors, catalog, opp) && (!predicate || predicate(u))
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
  if (candidates.length === 0 || count <= 0) return [];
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
 * 根據效果條款自動解析並執行 BS01–BS13 全系列標準與代表性效果句型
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

  // 0. 無色化（「このスピリットの色を無いものとして扱う」：如 BS13-011、BS13-052！）
  // 必須最優先處理，讓後續破壞／移除效果能立即以無色突破對手【裝甲】！
  if (ctx.sourceUnit && /このスピリットの色を無いものとして扱う/.test(text)) {
    ctx.sourceUnit.tempColorlessBattle = true;
    ctx.log(`【效果】${sourceCard.name}：本次戰鬥期間將自身視為無色（不受屬性【裝甲】阻擋）！`, 'effect');
    didSomething = true;
  }

  const effectColors = getEffectColors(ctx);

  // 1. 抽牌（支援「ドローする」「ドローし、」「ドローできる」與系統計數抽牌、隨後棄牌）
  const drawMatch =
    text.match(/デッキから(\d+)枚ドロー/) ||
    text.match(/(\d+)枚ドロー/) ||
    text.match(/抽\s*(\d+)\s*張/);
  if (drawMatch && !/相手のデッキから|消滅したスピリット1体につき/.test(text)) {
    let n = Math.min(6, Number(drawMatch[1]));
    // 支援「系統：…を持つ自分のスピリット1体につき、自分はデッキから1枚ドロー」
    if (/自分のスピリット1体につき.*1枚ドロー/.test(text)) {
      const sysMatches = [...text.matchAll(/「([^」]+)」/g)].map((m) => m[1]);
      if (sysMatches.length > 0) {
        let bestCount = 0;
        for (const s of sysMatches) {
          const cnt = self.field.filter((u) => catalog[u.cardId]?.systemsJa.includes(s)).length;
          if (cnt > bestCount) bestCount = cnt;
        }
        n = Math.min(6, bestCount);
      } else {
        n = Math.min(6, self.field.length);
      }
    }
    if (n > 0) {
      const actual = ctx.drawCards(playerIndex, n);
      ctx.log(`【效果】${sourceCard.name}：從牌組抽了 ${actual} 張牌。`, 'effect');
      didSomething = true;
    }

    const discardAfter = text.match(/その後、(?:自分は)?手札(\d+)枚を破棄/);
    if (discardAfter && self.hand.length > 0) {
      const dCount = Math.min(Number(discardAfter[1]), self.hand.length);
      for (let i = 0; i < dCount; i++) {
        const dropped = self.hand.pop();
        if (dropped) self.trash.unshift(dropped);
      }
      ctx.log(`【效果】${sourceCard.name}：依後續效果棄置了 ${dCount} 張手牌。`, 'effect');
    }
  }

  // 2. 公開牌組上方 X 張並檢索加入手牌（或免費召喚）
  // 修正重大 Bug：精確區分剩餘卡牌返回「牌組頂（デッキの上）」「牌組底（デッキの下）」「手牌」或「廢棄區」！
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
    const restToTop = /デッキの上に戻す/.test(text);
    const restToBottom = /デッキの下に戻す/.test(text);
    const restToHand = /他のカードのときは手札に加える/.test(text);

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
        if (
          freeSummon &&
          (c.category === 'brave' || c.category === 'spirit') &&
          self.reserve >= (c.levels[0]?.core ?? 1)
        ) {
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
            braves: [],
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
      } else if (restToHand) {
        self.hand.push(inst);
        addedNames.push(c.name);
      } else {
        leftover.push(inst);
      }
    }

    if (restToTop) {
      self.deck.unshift(...leftover);
    } else if (restToBottom) {
      self.deck.push(...leftover);
    } else {
      for (const inst of leftover) {
        self.trash.unshift(inst);
      }
    }

    const restLabel = restToTop ? '牌組頂' : restToBottom ? '牌組底' : '廢棄區';
    ctx.log(
      `【效果】${sourceCard.name}：公開牌組上方 ${n} 張，${
        addedNames.length > 0 ? `取得「${addedNames.join('、')}」` : '無符合條件卡牌'
      }${leftover.length > 0 ? `，其餘 ${leftover.length} 張移至${restLabel}` : ''}。`,
      'effect'
    );
    didSomething = true;
  }

  // 3. 增加能量（從空間置於預備區／生命值／此靈魂卡／廢棄區／己方靈魂卡）
  const coreGainMatch = text.match(
    /ボイドからコア(\d+)個を[、,]?(?:自分の)?(リザーブ|ライフ|このスピリット|トラッシュ|スピリット1体)/
  );
  if (coreGainMatch) {
    // 檢查「自分のライフが5以下のとき」等生命值上限條件（如 BS12-X05 戰神乙女維爾潔）
    const lifeCond = text.match(/自分のライフが(\d+)以下のとき/);
    if (!lifeCond || self.life <= Number(lifeCond[1])) {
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
  }

  // 3b. 將己方廢棄區所有能量置於己方靈魂卡上（如 BS02-097 ネイチャーフォース、BS04-089 グレートリンク）
  if (/自分のトラッシュにあるコアすべてを、.*自分のスピリット1体の上に置く/.test(text) && self.trashCores > 0 && self.field.length > 0) {
    const needAwaken = /【覚醒】を持つ/.test(text);
    const pool = needAwaken
      ? self.field.filter((u) => getUnitKeywords(u, catalog, self).includes('覺醒'))
      : self.field;
    const target = pool.find((u) => u.uid === ctx.targetUid) ?? pool[0];
    if (target) {
      const moved = self.trashCores;
      self.trashCores = 0;
      target.cores += moved;
      if (self.trashHasSoulCore) {
        self.trashHasSoulCore = false;
        target.hasSoulCore = true;
      }
      ctx.log(`【效果】${sourceCard.name}：將廢棄區全部 ${moved} 個能量置於「${catalog[target.cardId]?.name}」！`, 'effect');
      didSomething = true;
    }
  }

  // 4. BP+ 增益（支援半全形 +／＋、自身、單體指定、全體己方、合體交戰加成）
  const bpPlusMatch = text.match(/BP[+＋](\d+)/);
  if (bpPlusMatch) {
    let condOk = true;
    if (/相手の合体スピリットとバトルしたとき/.test(text)) {
      const otherUid =
        state.activePlayer === playerIndex ? state.battle.blockerUid : state.battle.attackerUid;
      const otherUnit = opp.field.find((u) => u.uid === otherUid);
      condOk = Boolean(otherUnit && getAttachedBraves(otherUnit).length > 0);
    }
    if (condOk) {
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
  }

  // 5. BP- 弱化對手（黃／紫）
  const bpMinusMatch = text.match(/BP[-－](\d+)/);
  if (bpMinusMatch) {
    const amount = Number(bpMinusMatch[1]);
    const isAllOpp = /相手のスピリットすべて/.test(text);
    const targets = isAllOpp
      ? opp.field.filter((u) => !hasArmorAgainst(u, effectColors, catalog, opp))
      : (() => {
          const t = pickOpponentUnit(opp, ctx.targetUid, effectColors, catalog);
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
      .filter((u) => !hasArmorAgainst(u, effectColors, catalog, opp))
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

  // 6b. 破壞 BP X 以下對手靈魂卡（支援 BS13-X01「このスピリットのブレイヴ1つにつき…破壊する」雙合體倍數！）
  const destroyBpMatch = text.match(/BP(\d+)以下の(?:相手の)?スピリット(\d+体|すべて)を破壊/);
  if (destroyBpMatch) {
    const maxBp = Number(destroyBpMatch[1]);
    const isAll = destroyBpMatch[2] === 'すべて';
    let count = isAll ? 99 : Number(destroyBpMatch[2].replace(/\D/g, '') || '1');
    if (/このスピリットのブレイヴ1つにつき/.test(text) && ctx.sourceUnit) {
      count *= Math.max(1, getAttachedBraves(ctx.sourceUnit).length);
    }
    const candidates = opp.field.filter(
      (u) =>
        getEffectiveBp(u, state, catalog) <= maxBp &&
        !hasArmorAgainst(u, effectColors, catalog, opp)
    );
    const chosen = selectTargets(candidates, ctx.targetUid, count);
    for (const t of chosen) {
      ctx.destroyUnit(oppIndex, t.uid, sourceCard.name);
      didSomething = true;
    }
  }

  // 6c. 破壞費用 X 以下（含疲勞限定）對手靈魂卡
  const destroyCostMatch =
    text.match(/(疲労状態の)?コスト(\d+)以下の(?:相手の)?スピリット(\d+体|すべて)を破壊/) ||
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
        !hasArmorAgainst(u, effectColors, catalog, opp)
    );
    const chosen = selectTargets(candidates, ctx.targetUid, count);
    for (const t of chosen) {
      ctx.destroyUnit(oppIndex, t.uid, sourceCard.name);
      didSomething = true;
    }
  }

  // 6c-2. 破壞對手場上費用最低的靈魂卡（如 BS12-084 マーキュリーゴブレット）
  if (/相手のフィールドで最もコストが低いスピリット(\d+)体を破壊/.test(text) && opp.field.length > 0) {
    const count = Number(RegExp.$1 || '1');
    const legal = opp.field.filter((u) => !hasArmorAgainst(u, effectColors, catalog, opp));
    if (legal.length > 0) {
      const minC = Math.min(...legal.map((u) => getUnitCost(u, catalog)));
      const lowest = legal.filter((u) => getUnitCost(u, catalog) === minC);
      for (const t of selectTargets(lowest, ctx.targetUid, count)) {
        ctx.destroyUnit(oppIndex, t.uid, sourceCard.name);
        didSomething = true;
      }
    }
  }

  // 6c-3. 破壞特定標誌數量的對手靈魂卡（如 BS12-007「シンボル1つを持つ相手のスピリット2体を破壊」「シンボル2つを持つ相手のスピリット1体を破壊」）
  const destroySymMatch = text.match(/シンボル(\d+)つを持つ相手のスピリット(\d+体|すべて)を破壊/);
  if (destroySymMatch) {
    const symReq = Number(destroySymMatch[1]);
    const count =
      destroySymMatch[2] === 'すべて' ? 99 : Number(destroySymMatch[2].replace(/\D/g, '') || '1');
    const candidates = opp.field.filter((u) => {
      const c = catalog[u.cardId];
      const braveSym = getAttachedBraves(u).reduce(
        (acc, b) => acc + (catalog[b.cardId]?.symbols ?? 0),
        0
      );
      const s = (c?.symbols ?? 1) + braveSym + u.tempSymbolsTurn;
      return s === symReq && !hasArmorAgainst(u, effectColors, catalog, opp);
    });
    for (const t of selectTargets(candidates, ctx.targetUid, count)) {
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
      (u) => u.exhausted && !hasArmorAgainst(u, effectColors, catalog, opp)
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

  // 6e-2. 破壞對手的合體卡（如 BS12-076 ブレイヴブレイク、BS13-X06 巨人勇者珀耳修斯！）
  if (/相手の合体スピリット1体のブレイヴ1つを破壊|相手のブレイヴ1つを破壊/.test(text)) {
    const repeat = /自分のネクサス1つにつき/.test(text) ? Math.max(0, self.nexuses.length) : 1;
    for (let r = 0; r < repeat; r++) {
      // 先找合體中的對手靈魂卡，再找靈魂狀態的合體卡
      const bravedOpp = opp.field.find(
        (u) =>
          getAttachedBraves(u).length > 0 && !hasArmorAgainst(u, effectColors, catalog, opp)
      );
      if (bravedOpp) {
        const list = getAttachedBraves(bravedOpp);
        const [removedBrave, ...rest] = list;
        setAttachedBraves(bravedOpp, rest);
        opp.trash.unshift({ uid: removedBrave.uid, cardId: removedBrave.cardId });
        ctx.log(
          `【效果】${sourceCard.name}：破壞對手合體靈魂卡上的合體卡「${catalog[removedBrave.cardId]?.name}」！`,
          'effect'
        );
        didSomething = true;
      } else {
        const spiritBrave = opp.field.find(
          (u) =>
            catalog[u.cardId]?.category === 'brave' &&
            !hasArmorAgainst(u, effectColors, catalog, opp)
        );
        if (spiritBrave) {
          ctx.destroyUnit(oppIndex, spiritBrave.uid, sourceCard.name);
          didSomething = true;
        }
      }
    }
  }

  // 6f. 無條件指定破壞對手靈魂卡（如「相手のスピリット1体を破壊する」）
  const destroyPlain = text.match(/(?:^|[、。』\s])相手のスピリット(\d+)体を破壊/);
  if (destroyPlain && !destroyBpMatch && !destroyCostMatch && !destroyExhausted && !destroySymMatch) {
    const count = Number(destroyPlain[1]);
    const candidates = opp.field.filter((u) => !hasArmorAgainst(u, effectColors, catalog, opp));
    const chosen = selectTargets(candidates, ctx.targetUid, count);
    for (const t of chosen) {
      ctx.destroyUnit(oppIndex, t.uid, sourceCard.name);
      didSomething = true;
    }
  }

  // 7. 紫屬性：移除對手靈魂卡上的能量至預備區／廢棄區／空間
  const coreRemoveMatch = text.match(
    /相手のスピリット(1体|すべて)?(?:上)?(?:の|から)コア(\d+)個(?:ずつ)?を相手の(リザーブ|トラッシュ|ボイド)に置く/
  );
  if (coreRemoveMatch) {
    const isAll = coreRemoveMatch[1] === 'すべて';
    const n = Number(coreRemoveMatch[2]);
    let dest = coreRemoveMatch[3];
    // BS12-X02 魔羯邪神修佩爾格 Lv2：効果で相手のリザーブに置かれるコアすべては相手のトラッシュに置かれる
    if (
      dest === 'リザーブ' &&
      self.field.some((ally) =>
        getActiveUnitClauses(ally, catalog).some(({ clause }) =>
          /効果で相手のリザーブに置かれるコアすべては相手のトラッシュに置かれる/.test(clause.body)
        )
      )
    ) {
      dest = 'トラッシュ';
    }
    const candidates = opp.field.filter(
      (u) =>
        u.cores > 0 &&
        !hasArmorAgainst(u, effectColors, catalog, opp) &&
        !hasCoreRemovalImmunity(u, catalog, state)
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

  // 7a-2. BS10-102 コアスティール等：「相手のスピリット1体の上のコアを、1個だけになるように相手の(リザーブ|トラッシュ)に置く」
  const coreLeaveOne = text.match(
    /相手のスピリット1体の上のコアを、1個だけになるように相手の(リザーブ|トラッシュ)に置く/
  );
  if (coreLeaveOne) {
    const dest = coreLeaveOne[1];
    const target = pickOpponentUnit(
      opp,
      ctx.targetUid,
      effectColors,
      catalog,
      (u) => u.cores > 1 && !hasCoreRemovalImmunity(u, catalog, state)
    );
    if (target) {
      const removed = target.cores - 1;
      target.cores = 1;
      if (dest === 'トラッシュ') opp.trashCores += removed;
      else opp.reserve += removed;
      ctx.log(`【效果】${sourceCard.name}：將對手「${catalog[target.cardId]?.name}」的能量削減至僅剩 1 個！`, 'effect');
      ctx.checkAnnihilation(oppIndex);
      didSomething = true;
    }
  }

  // 7a-3. BS13-X02 蛇皇神帝 Lv3：「このスピリットがブロックした相手のスピリット上のコアすべてをボイドに置く」
  if (/ブロックした相手のスピリット上のコアすべてをボイドに置く/.test(text) && state.battle.attackerUid) {
    const atkUnit = opp.field.find((u) => u.uid === state.battle.attackerUid);
    if (
      atkUnit &&
      atkUnit.cores > 0 &&
      !hasArmorAgainst(atkUnit, effectColors, catalog, opp) &&
      !hasCoreRemovalImmunity(atkUnit, catalog, state)
    ) {
      // 注意：靈魂能量依官方規則（Eternal Ver.17.0 P.57）不會進入空間，若整疊送入空間則靈魂能量留於預備區
      if (atkUnit.hasSoulCore) {
        opp.reserve += 1;
        opp.reserveHasSoulCore = true;
        atkUnit.hasSoulCore = false;
      }
      atkUnit.cores = 0;
      ctx.log(`【效果】${sourceCard.name}：將攻擊靈魂卡「${catalog[atkUnit.cardId]?.name}」上的所有一般能量送入空間！`, 'effect');
      ctx.checkAnnihilation(oppIndex);
      didSomething = true;
    }
  }

  // 7a-4. BS10-X02 雙魚賊神加萊昂：「このスピリット以外の、スピリットすべてのコア1個ずつを持ち主のリザーブに置く。この効果で消滅したスピリット1体につき、自分はデッキから1枚ドローする」
  if (/このスピリット以外の、スピリットすべてのコア1個ずつを持ち主のリザーブに置く/.test(text)) {
    const beforeCount = self.field.length + opp.field.length;
    for (const sideIdx of [playerIndex, oppIndex] as PlayerIndex[]) {
      const side = state.players[sideIdx];
      for (const u of side.field) {
        if (ctx.sourceUnit && u.uid === ctx.sourceUnit.uid) continue;
        if (u.cores <= 0) continue;
        if (sideIdx === oppIndex && hasArmorAgainst(u, effectColors, catalog, opp)) continue;
        if (hasCoreRemovalImmunity(u, catalog, state)) continue;
        const takeSoul = u.hasSoulCore && u.cores === 1;
        u.cores -= 1;
        side.reserve += 1;
        if (takeSoul) {
          u.hasSoulCore = false;
          side.reserveHasSoulCore = true;
        }
      }
      ctx.checkAnnihilation(sideIdx);
    }
    const afterCount = self.field.length + opp.field.length;
    const annihilated = Math.max(0, beforeCount - afterCount);
    ctx.log(`【效果】${sourceCard.name}：移除全場其他靈魂卡各 1 個能量至持有者預備區（消滅 ${annihilated} 體）！`, 'effect');
    if (annihilated > 0 && /消滅したスピリット1体につき、自分はデッキから1枚ドロー/.test(text)) {
      const drawn = ctx.drawCards(playerIndex, annihilated);
      ctx.log(`【效果】${sourceCard.name}：因消滅 ${annihilated} 體靈魂卡，抽了 ${drawn} 張牌！`, 'effect');
    }
    didSomething = true;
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
    } else if (takeSoul) {
      // 靈魂能量不可進入空間，安全返回預備區
      opp.reserve += 1;
      opp.reserveHasSoulCore = true;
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
      (u) => !u.exhausted && !hasArmorAgainst(u, effectColors, catalog, opp)
    );
    const chosen = selectTargets(candidates, ctx.targetUid, count);
    for (const t of chosen) {
      t.exhausted = true;
      ctx.log(`【效果】${sourceCard.name}：使對手「${catalog[t.cardId]?.name}」進入疲勞狀態！`, 'effect');
      didSomething = true;
    }
  }

  // 9. 使己方靈魂卡回復（含「この効果で回復した…スピリットはアタックできない」限制！）
  if (
    /自分のスピリット(?:\d+体|すべて)を回復させ|自分の.*スピリットすべてを回復させ|このスピリットは回復する|このスピリットを回復させ/.test(
      text
    )
  ) {
    if (/すべてを回復/.test(text)) {
      const refreshedUnits: FieldUnit[] = [];
      for (const u of self.field) {
        if (u.exhausted) {
          u.exhausted = false;
          refreshedUnits.push(u);
        }
      }
      // 處理全體回復魔法附帶的本回合禁止攻擊限制（如 BS01-142、BS09-076、BS11-079、BS06-103）
      if (/この効果で回復した.*スピリットはアタックできない/.test(text)) {
        for (const u of refreshedUnits) {
          const uCard = catalog[u.cardId];
          if (/【転召】を持たない/.test(text)) {
            if (!parseAscensionRequirement(uCard)) u.cannotAttackTurn = true;
          } else if (/合体スピリット以外の/.test(text)) {
            if (getAttachedBraves(u).length === 0) u.cannotAttackTurn = true;
          } else if (/系統：「([^」]+)」を持つスピリット以外の/.test(text)) {
            const reqSys = RegExp.$1;
            if (!uCard?.systemsJa.includes(reqSys)) u.cannotAttackTurn = true;
          } else {
            u.cannotAttackTurn = true;
          }
        }
      }
      ctx.log(`【效果】${sourceCard.name}：己方靈魂卡回復！`, 'effect');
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
      (u) => !hasArmorAgainst(u, effectColors, catalog, opp)
    );
    const chosen = selectTargets(candidates, ctx.targetUid, count);
    for (const t of chosen) {
      ctx.bounceUnit(oppIndex, t.uid, dest);
      didSomething = true;
    }
  }

  // 11. 廢棄區回收（紫／黃，含 BS12-X02 依系統數量回收紫卡！）
  const recoverMatch = text.match(
    /自分のトラッシュにある.*カード(\d+)枚を手札に戻す/
  );
  if (recoverMatch && self.trash.length > 0) {
    let want = Number(recoverMatch[1]);
    if (/自分のスピリット1体につき/.test(text)) {
      const sysMatches = [...text.matchAll(/「([^」]+)」/g)].map((m) => m[1]);
      want =
        sysMatches.length > 0
          ? self.field.filter((u) =>
              sysMatches.some((s) => catalog[u.cardId]?.systemsJa.includes(s))
            ).length
          : self.field.length;
    }
    const wantMagic = /マジックカード/.test(text);
    const wantSpirit = /スピリットカード/.test(text);
    const wantPurple = /紫のカード/.test(text);
    let recovered = 0;
    for (let i = 0; i < self.trash.length && recovered < want; ) {
      const c = catalog[self.trash[i].cardId];
      const okCat =
        (!wantMagic && !wantSpirit) ||
        (wantMagic && c?.category === 'magic') ||
        (wantSpirit && c?.category === 'spirit');
      const okCol = !wantPurple || Boolean(c?.colors.includes('purple'));
      if (okCat && okCol && self.trash[i].cardId !== sourceCard.id) {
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
  if (/シンボル(?:を)?1つ(?:を)?追加/.test(text)) {
    const target =
      (ctx.targetUid && ctx.targetOwner === playerIndex
        ? self.field.find((u) => u.uid === ctx.targetUid)
        : undefined) ??
      ctx.sourceUnit ??
      self.field[0];
    if (target) {
      target.tempSymbolsTurn += 1;
      ctx.log(`【效果】${sourceCard.name}：「${catalog[target.cardId]?.name}」本回合追加 1 個標誌！`, 'effect');
      didSomething = true;
    }
  }

  // 13b. 本回合賦予關鍵字（如 BS02-089【覚醒】、BS02-100【装甲:…】、BS05-082【粉砕】、BS08-084【強襲】）
  const grantTempKw = text.match(/このターンの間、自分の(.*)に“(【[^”]+)”という効果を与える/);
  if (grantTempKw) {
    const targetDesc = grantTempKw[1];
    const grantedText = grantTempKw[2];
    const isAll = targetDesc.includes('すべて');
    const targets = isAll
      ? self.field
      : selectTargets(self.field, ctx.targetUid, 1);
    for (const t of targets) {
      t.tempKeywordsTurn.push(grantedText);
    }
    if (targets.length > 0) {
      ctx.log(`【效果】${sourceCard.name}：本回合賦予「${grantedText.split('』')[0]}」效果！`, 'effect');
      didSomething = true;
    }
  }

  // 13c. 指定對手靈魂卡本回合／本次戰鬥無法阻擋（如 BS09-042、BS12-038、BS11-057）
  if (/相手のスピリット1体を指定する。この(?:バトル|ターン)の間、そのスピリットはブロックできない/.test(text)) {
    const target = pickOpponentUnit(opp, ctx.targetUid, effectColors, catalog);
    if (target) {
      target.cannotBlockTurn = true;
      ctx.log(`【效果】${sourceCard.name}：指定對手「${catalog[target.cardId]?.name}」本回合無法阻擋！`, 'effect');
      didSomething = true;
    }
  } else if (/相手のコスト([\d/・]+)のスピリットすべてはブロックできない/.test(text)) {
    const costs = RegExp.$1.split(/[/・]/).map(Number);
    for (const u of opp.field) {
      if (costs.includes(getUnitCost(u, catalog)) && !hasArmorAgainst(u, effectColors, catalog, opp)) {
        u.cannotBlockTurn = true;
        didSomething = true;
      }
    }
    if (didSomething) {
      ctx.log(`【效果】${sourceCard.name}：對手指定費用的靈魂卡本回合無法阻擋！`, 'effect');
    }
  }

  // 14. 結束戰鬥／結束攻擊階段／生命值防護／封鎖對手魔法／無法被阻擋
  if (/今行っているバトルをただちに終了/.test(text) && ctx.endBattleImmediate) {
    ctx.log(`【效果】${sourceCard.name}：立即結束目前進行中的戰鬥！`, 'effect');
    ctx.endBattleImmediate();
    return true;
  }
  if (/アタックステップを終了する/.test(text)) {
    state.battle.endAttackStepPending = true;
    ctx.log(`【效果】${sourceCard.name}：本次戰鬥結束後將強制結束攻擊階段！`, 'effect');
    didSomething = true;
  }
  if (/自分のライフは0にならない/.test(text)) {
    state.battle.lifeFloorZeroProtected = true;
    ctx.log(`【效果】${sourceCard.name}：防禦護盾展開！生命值不會降至 0！`, 'effect');
    didSomething = true;
  } else if (/自分のライフは(\d+)以上減らされない/.test(text)) {
    const cap = Math.max(0, Number(RegExp.$1) - 1);
    state.battle.maxLifeLossThisBattle =
      state.battle.maxLifeLossThisBattle !== null && state.battle.maxLifeLossThisBattle !== undefined
        ? Math.min(state.battle.maxLifeLossThisBattle, cap)
        : cap;
    ctx.log(`【效果】${sourceCard.name}：本次戰鬥生命值最多只會減少 ${cap} 點！`, 'effect');
    didSomething = true;
  } else if (/自分のライフは減らない|ライフは減らない|ライフは減らされない/.test(text)) {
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
 * 觸發對手靈魂卡被破壞時的己方場地連動效果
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
 * 觸發「BP 比較僅破壞對手靈魂卡時」之戰勝連動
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
 * 觸發攻擊時效果 ＋ 星座編關鍵字（【激突】【粉砕】【呪擊】【暴風】【強襲】【光芒】）＋ 對手攻擊時反應（如 BS10-X04 月光龍回復！）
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
  const opp = state.players[oppIndex];
  const card = catalog[unit.cardId];
  if (!card) return;

  const lv = getUnitLevel(unit, catalog);
  const keywords = getUnitKeywords(unit, catalog, self);
  const activeClauses = getActiveUnitClauses(unit, catalog);
  const activeText = activeClauses.map((x) => x.clause.body).join('\n');

  // BS13-015 光環：アタックしている【呪撃】/【不死】を持つ自分のスピリットすべての色を無いものとして扱う
  if (
    (keywords.includes('呪擊') || keywords.includes('不死')) &&
    self.field.some((ally) =>
      getActiveUnitClauses(ally, catalog).some(({ clause }) =>
        /アタックしている【呪撃】\/【不死】を持つ自分のスピリットすべての色を無いものとして扱う/.test(
          clause.body
        )
      )
    )
  ) {
    unit.tempColorlessBattle = true;
    ctx.log(`【效果】「${card.name}」受友軍無色化光環影響，本次戰鬥視為無色！`, 'effect');
  }

  // 【激突】
  if (keywords.includes('激突')) {
    state.battle.clashActive = true;
    ctx.log(`【激突】${card.name} 發動激突！對手若有回復狀態靈魂卡必須進行阻擋！`, 'battle');
  }

  // 【呪擊】
  if (keywords.includes('呪擊')) {
    state.battle.curseActive = true;
    ctx.log(`【呪擊】${card.name} 的呪擊準備就緒！若被阻擋將於戰鬥結束時破壞阻擋者。`, 'battle');
  }

  // 【光芒】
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

  // 對手場地的「相手のスピリットがアタックしたとき、このスピリットは回復する」（如 BS10-X04 月光龍、BS12-X04 月光神龍！）
  for (const defUnit of opp.field) {
    if (!defUnit.exhausted) continue;
    for (const { clause, sourceCard } of getActiveUnitClauses(defUnit, catalog)) {
      if (/相手のスピリットがアタックしたとき、このスピリットは回復する/.test(clause.body)) {
        defUnit.exhausted = false;
        ctx.log(`【效果】對手「${sourceCard.name}」因我方宣告攻擊而自動回復！`, 'effect');
      }
    }
  }
}

/**
 * 觸發阻擋時效果（含『阻擋時』『戰鬥時』）＋ 攻擊方【暴風】結算（嚴格遵守對手裝甲判定！）
 */
export function triggerOnBlockEffects(ctx: EffectContext): void {
  const unit = ctx.sourceUnit;
  if (!unit) return;
  const { state, catalog } = ctx;

  if (state.battle.windstormCount > 0) {
    const def = state.players[ctx.playerIndex];
    const atkUnit = state.players[ctx.playerIndex === 0 ? 1 : 0].field.find(
      (u) => u.uid === state.battle.attackerUid
    );
    const atkColors: CardColor[] = atkUnit ? getUnitColors(atkUnit, catalog) : ['green'];
    const targets = def.field.filter(
      (u) => !u.exhausted && !hasArmorAgainst(u, atkColors, catalog, def)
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
 * 檢查靈動魔法是否記載「この効果は、メインステップで使えない／使用できない」（官方卡面限制！）
 */
export function isFlashEffectForbiddenInMainStep(card: CardData): boolean {
  const clauses = parseCardClauses(card).filter((c) => c.isFlash);
  if (clauses.length === 0) return false;
  return clauses.every((c) => /メインステップで(?:は)?使(?:え|用でき)ない/.test(c.body));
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
 * 檢查場上是否允許【超覺醒】從預備區取用能量（如 BS13-002 Lv2！）
 */
export function canSuperAwakenFromReserve(
  ownerState: Pick<GameState['players'][0], 'field' | 'nexuses'>,
  catalog: CardCatalog
): boolean {
  return ownerState.field.some((ally) =>
    getActiveUnitClauses(ally, catalog).some(({ clause }) =>
      /【超覚醒】の効果を使用するとき.*自分のリザーブからコアを置くことができる/.test(clause.body)
    )
  );
}

/**
 * 檢查手牌中是否為【神速】靈魂卡（含 BS08-073 等暫時效果以外之原生神速卡）
 */
export function isSwiftCard(card: CardData): boolean {
  return (
    card.category === 'spirit' &&
    (card.keywords.includes('神速') || /【神速】/.test(card.effectsJa.join('\n')))
  );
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
