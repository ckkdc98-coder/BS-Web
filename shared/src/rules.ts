import {
  AttachedBrave,
  CardColor,
  CardData,
  DeckList,
  FieldNexus,
  FieldUnit,
  GameState,
  PlayerIndex,
  PlayerState,
} from './types.js';

export type CardCatalog = Record<string, CardData>;

export interface EffectClause {
  raw: string;
  levels: number[] | null;
  requiresBrave: boolean;
  isFlash: boolean;
  isMain: boolean;
  timingTags: string[];
  body: string;
}

export interface SymbolToken {
  colors: CardColor[];
  sourceUid: string;
}

export interface ReductionDetail {
  baseCost: number;
  reducedBy: number;
  actualCost: number;
  matchedIndices: number[];
  symbolCounts: Record<CardColor, number>;
}

export interface AscensionRequirement {
  raw: string;
  minCost: number;
  systemsJa: string[];
  destination: 'void' | 'trash';
}

const JA_COLOR_TO_KEY: Record<string, CardColor> = {
  赤: 'red',
  紅: 'red',
  紫: 'purple',
  緑: 'green',
  綠: 'green',
  白: 'white',
  黄: 'yellow',
  黃: 'yellow',
  青: 'blue',
  藍: 'blue',
};

/**
 * 取得靈魂卡上所有已合體的合體卡清單（相容單一 brave 欄位與最多 2 張 braves 陣列，支援 BS13-X01 雙重合體！）
 */
export function getAttachedBraves(unit: Pick<FieldUnit, 'brave' | 'braves'>): AttachedBrave[] {
  if (unit.braves && unit.braves.length > 0) return unit.braves;
  return unit.brave ? [unit.brave] : [];
}

/**
 * 同步設定靈魂卡上的合體卡陣列與舊版單一 brave 指標
 */
export function setAttachedBraves(unit: FieldUnit, list: AttachedBrave[]): void {
  unit.braves = [...list];
  unit.brave = list[0] ?? null;
}

/**
 * 將卡牌的日文效果段落精確拆解為獨立的 EffectClause，
 * 解決同一段落包含多個 ［Lv...］、混合半全形括號、以及 【合体時】［Lv3］ 等順序問題。
 */
export function parseCardClauses(card: CardData): EffectClause[] {
  const sourceLines = card.effectsJa.length > 0 ? card.effectsJa : card.effects;
  const clauses: EffectClause[] = [];

  for (const para of sourceLines) {
    if (!para || !para.trim()) continue;
    const normalized = para.replace(/\r\n/g, '\n');
    const chunks = normalized
      .split(
        /(?=(?:【合体時】|《合体時》|【合體中】)|(?<!(?:【合体時】|《合体時》|【合體中】)\s*)[\[［](?:Lv\d|メイン|フラッシュ|主要|靈動))/g
      )
      .map((s) => s.trim())
      .filter(Boolean);

    for (const chunk of chunks) {
      if (/^《合[体體][条條]件[：:]/.test(chunk) && chunk.length < 44) continue;

      const requiresBrave = /(?:《合体時》|【合体時】|【合体中】|【合體中】|《合體時》)/.test(chunk);

      let levels: number[] | null = null;
      const lvMatch = chunk.match(/[\[［](Lv\d(?:[-－・~～]Lv\d)*)(?:[：:][^\]]*)?[\]］]/i);
      if (lvMatch) {
        const nums = [...lvMatch[1].matchAll(/Lv(\d)/gi)].map((m) => Number(m[1]));
        if (nums.length > 0) levels = nums;
      }

      const isFlash =
        /[\[［](?:Lv[^\]］]*[：:])?(?:フラッシュ|靈動)[\]］]/.test(chunk) ||
        /【(?:超)?(?:覚醒|覺醒)】/.test(chunk) ||
        /【神速】/.test(chunk);
      const isMain = /[\[［](?:メイン|主要)[\]］]/.test(chunk);

      const timingTags = [...chunk.matchAll(/『([^』]+)』/g)].map((m) => m[1]);

      clauses.push({
        raw: chunk,
        levels,
        requiresBrave,
        isFlash,
        isMain,
        timingTags,
        body: chunk,
      });
    }
  }

  return clauses;
}

/**
 * 判斷指定條款對目前場上靈魂卡／合體靈魂卡是否生效
 */
export function isClauseActiveOnUnit(
  clause: EffectClause,
  unit: FieldUnit,
  currentLv: number,
  fromAttachedBrave = false
): boolean {
  const hasBrave = getAttachedBraves(unit).length > 0;
  if (fromAttachedBrave) {
    if (!clause.requiresBrave) return false;
  } else {
    if (clause.requiresBrave && !hasBrave) return false;
    if (clause.levels && !clause.levels.includes(currentLv)) return false;
  }
  return true;
}

/**
 * 取得靈魂卡／合體靈魂卡目前啟用中的所有效果條款（含雙重合體之全部合體卡條款）
 */
export function getActiveUnitClauses(
  unit: FieldUnit,
  catalog: CardCatalog
): { clause: EffectClause; sourceCard: CardData }[] {
  const card = catalog[unit.cardId];
  if (!card) return [];
  const lv = getUnitLevel(unit, catalog);
  if (lv <= 0) return [];

  const result: { clause: EffectClause; sourceCard: CardData }[] = [];
  for (const clause of parseCardClauses(card)) {
    if (isClauseActiveOnUnit(clause, unit, lv, false)) {
      result.push({ clause, sourceCard: card });
    }
  }
  for (const b of getAttachedBraves(unit)) {
    const bCard = catalog[b.cardId];
    if (bCard) {
      for (const clause of parseCardClauses(bCard)) {
        if (isClauseActiveOnUnit(clause, unit, lv, true)) {
          result.push({ clause, sourceCard: bCard });
        }
      }
    }
  }
  return result;
}

/**
 * 取得核心卡目前啟用中的所有效果條款
 */
export function getActiveNexusClauses(
  nexus: FieldNexus,
  catalog: CardCatalog
): { clause: EffectClause; sourceCard: CardData }[] {
  const card = catalog[nexus.cardId];
  if (!card) return [];
  const lv = getNexusLevel(nexus, catalog);
  const result: { clause: EffectClause; sourceCard: CardData }[] = [];
  for (const clause of parseCardClauses(card)) {
    if (!clause.levels || clause.levels.includes(lv)) {
      result.push({ clause, sourceCard: card });
    }
  }
  return result;
}

/**
 * 計算靈魂卡目前的 Lv（能量低於 Lv1 需求回傳 0）
 */
export function getUnitLevel(unit: FieldUnit, catalog: CardCatalog): number {
  const card = catalog[unit.cardId];
  if (!card || card.levels.length === 0) return unit.cores > 0 ? 1 : 0;
  let lv = 0;
  for (const row of card.levels) {
    if (unit.cores >= row.core) {
      lv = row.lv;
    }
  }
  return lv;
}

/**
 * 計算核心卡目前的 Lv（無能量時維持 Lv1）
 */
export function getNexusLevel(nexus: FieldNexus, catalog: CardCatalog): number {
  const card = catalog[nexus.cardId];
  if (!card || card.levels.length === 0) return 1;
  let lv = 1;
  for (const row of card.levels) {
    if (nexus.cores >= row.core) {
      lv = row.lv;
    }
  }
  return lv;
}

/**
 * 計算靈魂卡目前的合計費用（含所有已合體之合體卡費用加算）
 */
export function getUnitCost(unit: FieldUnit, catalog: CardCatalog): number {
  let total = catalog[unit.cardId]?.cost ?? 0;
  for (const b of getAttachedBraves(unit)) {
    total += catalog[b.cardId]?.cost ?? 0;
  }
  return total;
}

/**
 * 計算靈魂卡目前的有效顏色（支援合體追加顏色、「〜としても扱う」與「色を無いものとして扱う」無色化！）
 */
export function getUnitColors(unit: FieldUnit, catalog: CardCatalog): CardColor[] {
  if (unit.tempColorlessBattle) return [];

  const activeClauses = getActiveUnitClauses(unit, catalog);
  for (const { clause } of activeClauses) {
    if (clause.timingTags.length === 0 && /このスピリットの色を無いものとして扱う/.test(clause.body)) {
      return [];
    }
  }

  const set = new Set<CardColor>(catalog[unit.cardId]?.colors ?? []);
  for (const b of getAttachedBraves(unit)) {
    for (const c of catalog[b.cardId]?.colors ?? []) {
      set.add(c);
    }
  }

  for (const { clause } of activeClauses) {
    if (clause.timingTags.length > 0) continue;
    const treatMatches = clause.body.matchAll(/([赤紫緑白黄青紅綠黃藍])のスピリットとしても扱う/g);
    for (const m of treatMatches) {
      const col = JA_COLOR_TO_KEY[m[1]];
      if (col) set.add(col);
    }
  }
  return Array.from(set);
}

/**
 * 檢查指定靈魂卡是否受到「無法移除能量」保護（如 BS10-X01 幻羅星龍、BS13-X03 Lv3、BS13-065 Lv2）
 * 官方規則：寫有「お互い、このスピリット上に置いてあるコアは取り除くことはできない」時，
 * 不僅對手效果無法移除，連持有者自己也不能在主要階段移走、支付費用或用於【覺醒】／【転召】！
 */
export function hasCoreRemovalImmunity(
  unit: FieldUnit,
  catalog: CardCatalog,
  state?: GameState,
  opts?: { byOwner?: boolean; forAscension?: boolean }
): boolean {
  for (const { clause } of getActiveUnitClauses(unit, catalog)) {
    if (/コア(?:は|を)?.*取り除くこと(?:は|が)できない/.test(clause.body)) {
      if (opts?.forAscension && /【転召】以外で/.test(clause.body)) {
        continue;
      }
      return true;
    }
  }

  if (state) {
    for (const pIdx of [0, 1] as PlayerIndex[]) {
      const p = state.players[pIdx];
      for (const u of p.field) {
        for (const { clause } of getActiveUnitClauses(u, catalog)) {
          if (/お互い、スピリットすべての上のコアは.*取り除くこと(?:は|が)できない/.test(clause.body)) {
            if (opts?.forAscension && /【転召】以外で/.test(clause.body)) continue;
            return true;
          }
        }
      }
      for (const n of p.nexuses) {
        for (const { clause } of getActiveNexusClauses(n, catalog)) {
          // BS13-065 Lv2：『相手のメインステップ』相手のスピリットすべての上のコアは、相手の効果以外では取り除くことはできない
          if (
            opts?.byOwner &&
            pIdx !== unit.owner &&
            state.phase === 'main' &&
            state.activePlayer === unit.owner &&
            /相手のスピリットすべての上のコアは、相手の効果以外では取り除くことはできない/.test(clause.body)
          ) {
            return true;
          }
        }
      }
    }
  }

  return false;
}

/**
 * 檢查指定靈魂卡是否為「無法阻擋」（修正先前因『相手のアタックステップ』標籤導致漏判的重大 Bug！）
 */
export function unitCannotBlock(
  unit: FieldUnit,
  catalog: CardCatalog,
  attackerBp?: number,
  ownerState?: Pick<PlayerState, 'field' | 'nexuses'>
): boolean {
  if (unit.cannotBlockTurn) return true;

  for (const { clause } of getActiveUnitClauses(unit, catalog)) {
    // 排除指定對手不能阻擋的進攻型效果（如「相手のスピリット1体を指定する…ブロックできない」「相手は…ブロックできない」）
    if (/相手のスピリット\d*体を指定|相手のコスト.*ブロックできない|相手は.*ブロックできない/.test(clause.body)) {
      continue;
    }
    if (/このスピリットよりBPが低いスピリットをブロックできない/.test(clause.body)) {
      if (attackerBp !== undefined) {
        const myBp = getUnitBP(unit, catalog, ownerState);
        if (attackerBp < myBp) return true;
      }
      continue;
    }
    if (/このスピリットは.*ブロックできない/.test(clause.body)) {
      return true;
    }
  }
  return false;
}

/**
 * 檢查指定靈魂卡目前是否因自身或場地封鎖效果而「無法攻擊」（回傳不可攻擊原因，null 代表可攻擊）
 */
export function getUnitAttackRestriction(
  unit: FieldUnit,
  state: GameState,
  catalog: CardCatalog
): string | null {
  if (unit.cannotAttackTurn) {
    return '此靈魂卡受本回合效果限制，無法攻擊';
  }

  const pIdx = unit.owner;
  const oppIdx: PlayerIndex = pIdx === 0 ? 1 : 0;
  const self = state.players[pIdx];
  const opp = state.players[oppIdx];
  const card = catalog[unit.cardId];
  const unitCost = getUnitCost(unit, catalog);

  // BS04-042：「鎧装獣」の持つ「アタックできない」効果は発揮されない
  const ignoreOwnCannotAttack =
    Boolean(card?.nameJa?.includes('鎧装獣')) &&
    self.field.some((ally) =>
      getActiveUnitClauses(ally, catalog).some(({ clause }) =>
        /「鎧装獣」.*「アタックできない」効果は発揮されない/.test(clause.body)
      )
    );

  if (!ignoreOwnCannotAttack) {
    for (const { clause } of getActiveUnitClauses(unit, catalog)) {
      if (/相手のフィールドに赤のスピリットがいない間、このスピリットはアタックできない/.test(clause.body)) {
        const oppHasRed = opp.field.some((o) => getUnitColors(o, catalog).includes('red'));
        if (!oppHasRed) return '對手場上沒有紅屬性靈魂卡，此靈魂卡無法攻擊';
        continue;
      }
      if (/このスピリットはアタックできない/.test(clause.body) && !/コアを置いたターン/.test(clause.body)) {
        return `「${card?.name ?? unit.cardId}」目前 Lv 持有無法攻擊限制`;
      }
    }
  }

  // 檢查全場（雙方靈魂卡與核心卡）的攻擊封鎖光環
  for (const sideIdx of [0, 1] as PlayerIndex[]) {
    const side = state.players[sideIdx];
    const isOppAura = sideIdx !== pIdx;

    for (const u of side.field) {
      for (const { clause, sourceCard } of getActiveUnitClauses(u, catalog)) {
        // BS12-X05 戰神乙女維爾潔：相手のコスト2/3/5/7/11のスピリットはアタックできない
        if (isOppAura) {
          const oppCostLock = clause.body.match(/相手のコスト([\d/・]+)のスピリットはアタックできない/);
          if (oppCostLock) {
            const lockedCosts = oppCostLock[1].split(/[/・]/).map(Number);
            if (lockedCosts.includes(unitCost)) {
              return `受對手「${sourceCard.name}」封鎖：費用 ${unitCost} 的靈魂卡無法攻擊`;
            }
          }
          // SD03-009：自分のフィールドに合体スピリットがいる間、コスト4以下のスピリットはアタックできない
          if (
            /自分のフィールドに合体スピリットがいる間、コスト(\d+)以下のスピリットはアタックできない/.test(
              clause.body
            )
          ) {
            const maxC = Number(RegExp.$1);
            if (side.field.some((x) => getAttachedBraves(x).length > 0) && unitCost <= maxC) {
              return `受對手「${sourceCard.name}」封鎖：費用 ${maxC} 以下的靈魂卡無法攻擊`;
            }
          }
        }
        // BS13-035：コスト0/1/4のスピリットすべてはアタックできない
        const allCostLock = clause.body.match(/コスト([\d/・]+)のスピリットすべてはアタックできない/);
        if (allCostLock) {
          const lockedCosts = allCostLock[1].split(/[/・]/).map(Number);
          if (lockedCosts.includes(unitCost)) {
            return `受「${sourceCard.name}」封鎖：費用 ${unitCost} 的靈魂卡無法攻擊`;
          }
        }
      }
    }

    for (const n of side.nexuses) {
      for (const { clause, sourceCard } of getActiveNexusClauses(n, catalog)) {
        // BS08-057：コアが1個しか置かれていないスピリットはアタックできない
        if (/コアが1個しか置かれていないスピリットはアタックできない/.test(clause.body) && unit.cores === 1) {
          return `受核心卡「${sourceCard.name}」限制：僅放置 1 個能量的靈魂卡無法攻擊`;
        }
        // BS13-071：自分のスピリットが3体以下のとき…アタックできない
        if (/スピリットが3体以下のとき.*アタックできない/.test(clause.body) && self.field.length <= 3) {
          return `受核心卡「${sourceCard.name}」限制：場上靈魂卡 3 體以下時無法攻擊`;
        }
      }
    }
  }

  return null;
}

/**
 * 檢查攻擊靈魂卡是否具備「指定攻擊（指定對手靈魂卡進行攻擊）」（如 SD03-006、BS11-X01、BS11-X02、BS13-X01）
 */
export function getDesignatedAttackFilter(
  unit: FieldUnit,
  ownerState: Pick<PlayerState, 'field' | 'nexuses'>,
  catalog: CardCatalog
): ((oppUnit: FieldUnit) => boolean) | null {
  const unitCard = catalog[unit.cardId];
  if (!unitCard) return null;

  let allowAny = false;
  let allowRefreshedOnly = false;
  let allowBravedOnly = false;

  for (const { clause } of getActiveUnitClauses(unit, catalog)) {
    if (/回復状態の相手のスピリット1体を指定し、そのスピリットにアタックできる/.test(clause.body)) {
      allowRefreshedOnly = true;
    } else if (/相手の合体スピリット1体を指定し、その合体スピリットにアタックできる/.test(clause.body)) {
      allowBravedOnly = true;
    } else if (/相手のスピリット1体を指定し、そのスピリットにアタックできる/.test(clause.body)) {
      if (!/系統：/.test(clause.body)) {
        allowAny = true;
      }
    }
  }

  // 檢查己方友軍光環賦予的指定攻擊（如 BS13-X01 光導/星魂、BS11-X01 星竜）
  for (const ally of ownerState.field) {
    for (const { clause } of getActiveUnitClauses(ally, catalog)) {
      if (/を持つ自分のスピリットすべては、アタックするとき相手のスピリット1体を指定し、そのスピリットにアタックできる/.test(clause.body)) {
        const sysMatches = [...clause.body.matchAll(/「([^」]+)」/g)].map((m) => m[1]);
        if (sysMatches.length === 0 || sysMatches.some((s) => unitCard.systemsJa.includes(s))) {
          allowAny = true;
        }
      }
    }
  }

  if (allowAny) return () => true;
  if (allowRefreshedOnly && allowBravedOnly) {
    return (t) => !t.exhausted || getAttachedBraves(t).length > 0;
  }
  if (allowRefreshedOnly) return (t) => !t.exhausted;
  if (allowBravedOnly) return (t) => getAttachedBraves(t).length > 0;
  return null;
}

/**
 * 檢查場地常駐效果是否保護防禦方免於本次未被阻擋攻擊的生命值傷害
 * （例如 BS09-031 BP3000以下、BS09-036 コスト4以下、BS07-005 コスト2以下、BS12-020 合體2標誌等）
 */
export function checkFieldLifeProtection(
  attacker: FieldUnit,
  state: GameState,
  catalog: CardCatalog
): string | null {
  const atkIdx = attacker.owner;
  const defIdx: PlayerIndex = atkIdx === 0 ? 1 : 0;
  const atkCost = getUnitCost(attacker, catalog);
  const atkLv = getUnitLevel(attacker, catalog);
  const atkBp = getUnitBP(attacker, catalog, state.players[atkIdx], {
    activePlayer: state.activePlayer,
    phase: state.phase,
  });
  const atkSyms = getUnitSymbols(attacker, catalog);
  const atkHasBrave = getAttachedBraves(attacker).length > 0;
  const atkHasAscension = parseAscensionRequirement(catalog[attacker.cardId]) !== null;

  const inspectClause = (body: string, ownerIdx: PlayerIndex, sourceName: string, sourceUnit?: FieldUnit): string | null => {
    if (!/ライフは減らされない|ライフは減らない/.test(body)) return null;
    const isMutual = /お互いのライフ/.test(body);
    if (!isMutual && ownerIdx !== defIdx) return null;

    const bpCap = body.match(/BP(\d+)以下のスピリットのアタックでは/);
    if (bpCap && atkBp <= Number(bpCap[1])) return sourceName;

    if (/コスト3以下のLv1のスピリットのアタックでは/.test(body)) {
      if (atkCost <= 3 && atkLv === 1) return sourceName;
      return null;
    }

    if (/【転召】を持たないコスト([\d/・]+)のスピリットのアタックでは/.test(body)) {
      const costs = RegExp.$1.split(/[/・]/).map(Number);
      if (!atkHasAscension && costs.includes(atkCost)) return sourceName;
      return null;
    }

    const costExact = body.match(/コスト([\d/・]+)のスピリットのアタックでは/);
    if (costExact && !body.includes('以下')) {
      const costs = costExact[1].split(/[/・]/).map(Number);
      if (costs.includes(atkCost)) return sourceName;
    }

    const costMax = body.match(/コスト(\d+)以下のスピリットのアタックでは/);
    if (costMax && !/疲労させることで/.test(body)) {
      if (atkCost <= Number(costMax[1])) return sourceName;
    }

    if (/シンボル2つを持つ合体スピリットのアタックでは/.test(body) && !/疲労させることで/.test(body)) {
      if (atkHasBrave && atkSyms >= 2) return sourceName;
    } else if (/シンボル2つを持つ相手のスピリットのアタックでは/.test(body)) {
      if (atkSyms >= 2) return sourceName;
    }

    if (
      sourceUnit &&
      /ブロックされなかった相手のスピリットのBPがこのスピリットのBP以下のとき/.test(body)
    ) {
      const guardBp = getUnitBP(sourceUnit, catalog, state.players[ownerIdx], {
        activePlayer: state.activePlayer,
        phase: state.phase,
      });
      if (atkBp <= guardBp) return sourceName;
    }

    return null;
  };

  for (const sideIdx of [defIdx, atkIdx] as PlayerIndex[]) {
    const side = state.players[sideIdx];
    for (const u of side.field) {
      for (const { clause, sourceCard } of getActiveUnitClauses(u, catalog)) {
        const hit = inspectClause(clause.body, sideIdx, sourceCard.name, u);
        if (hit) return hit;
      }
    }
    for (const n of side.nexuses) {
      for (const { clause, sourceCard } of getActiveNexusClauses(n, catalog)) {
        const hit = inspectClause(clause.body, sideIdx, sourceCard.name);
        if (hit) return hit;
      }
    }
  }
  return null;
}

/**
 * 檢查對手場上是否有可發動【氷壁：色】抵銷魔法卡的回復狀態靈魂卡（支援 BS09-062 以核心卡代替疲勞）
 */
export function findIceWallResponder(
  defender: PlayerState,
  magicColors: CardColor[],
  catalog: CardCatalog
): { unit: FieldUnit; substituteNexus?: FieldNexus } | null {
  if (magicColors.length === 0) return null;

  const colorMap: Record<CardColor, string[]> = {
    red: ['赤', '紅'],
    purple: ['紫'],
    green: ['緑', '綠'],
    white: ['白'],
    yellow: ['黄', '黃'],
    blue: ['青', '藍'],
  };

  const canSubNexus = defender.field.some((ally) =>
    getActiveUnitClauses(ally, catalog).some(({ clause }) =>
      /自分のスピリットの【氷壁】の効果を、自分のネクサス1つを代わりに疲労させることで使用できる/.test(
        clause.body
      )
    )
  );
  const refreshedNexus = canSubNexus ? defender.nexuses.find((n) => !n.exhausted) : undefined;

  for (const u of defender.field) {
    if (u.exhausted && !refreshedNexus) continue;
    for (const { clause } of getActiveUnitClauses(u, catalog)) {
      const m = clause.body.match(/【(?:氷壁|冰壁)[：:]([^】]+)】/);
      if (!m) continue;
      const spec = m[1];
      const matchesColor =
        spec.includes('全') ||
        magicColors.some((col) => colorMap[col].some((ch) => spec.includes(ch)));
      if (matchesColor) {
        return { unit: u, substituteNexus: u.exhausted ? refreshedNexus : undefined };
      }
    }
  }
  return null;
}

/**
 * 解析卡牌召喚時的【転召】條件（涵蓋 BS05–BS12 全部 106 張【転召】靈魂卡！）
 */
export function parseAscensionRequirement(card: CardData | undefined): AscensionRequirement | null {
  if (!card || card.category !== 'spirit') return null;
  const joined = card.effectsJa.join('\n');
  // 必須是該卡自身的召喚條件【転召...】（而非「【転召】を持つスピリット」或「【転召】の対象になったとき」）
  const m = joined.match(/(?:^|\n)\s*(【転召(?:[：:]([^】]+))?】)/);
  if (!m) {
    // 部分舊卡（BS05-BS07）寫為「【転召】召喚コスト支払い後、自分のスピリット1体の上のコアすべてをボイドに置かなければならない」
    const inline = joined.match(/(【転召(?:[：:]([^】]+))?】)\s*召喚コスト支払い後/);
    if (!inline) return null;
    return buildAscensionReq(inline[1], inline[2] ?? '', joined);
  }
  return buildAscensionReq(m[1], m[2] ?? '', joined);
}

function buildAscensionReq(raw: string, spec: string, fullText: string): AscensionRequirement {
  const destination: 'void' | 'trash' =
    spec.includes('トラッシュ') || /トラッシュに置かなければならない/.test(fullText)
      ? 'trash'
      : 'void';

  let minCost = 0;
  const costM = spec.match(/コスト(\d+)以上/) || fullText.match(/自分のコスト(\d+)以上のスピリット1体/);
  if (costM) minCost = Number(costM[1]);

  const systemsJa: string[] = [];
  const leftPart = spec.split('/')[0]?.trim() ?? '';
  if (leftPart && !leftPart.startsWith('コスト') && leftPart !== 'ボイド' && leftPart !== 'トラッシュ') {
    systemsJa.push(leftPart);
  }

  return { raw, minCost, systemsJa, destination };
}

/**
 * 檢查場上靈魂卡是否可作為【転召】的指定對象（含 BS05-007 疲勞代替移除能量判定）
 */
export function canServeAsAscensionTribute(
  unit: FieldUnit,
  req: AscensionRequirement,
  catalog: CardCatalog,
  state?: GameState
): boolean {
  if (unit.cores <= 0) return false;
  if (hasCoreRemovalImmunity(unit, catalog, state, { byOwner: true, forAscension: true })) {
    return false;
  }
  if (req.minCost > 0 && getUnitCost(unit, catalog) < req.minCost) {
    return false;
  }
  if (req.systemsJa.length > 0) {
    const uCard = catalog[unit.cardId];
    if (!uCard || !req.systemsJa.some((s) => uCard.systemsJa.includes(s))) {
      return false;
    }
  }
  return true;
}

/**
 * 檢查靈魂卡是否具備「成為【転召】對象時，可藉疲勞自身代替移除能量」（如 BS05-007 真紅の龍使いロッソ）
 */
export function hasAscensionExhaustSubstitute(unit: FieldUnit, catalog: CardCatalog): boolean {
  if (unit.exhausted) return false;
  return getActiveUnitClauses(unit, catalog).some(({ clause }) =>
    /このスピリットが【転召】の対象になったとき、このスピリットを疲労させることで/.test(clause.body)
  );
}

/**
 * 收集玩家場地上所有獨立的標誌 Token（每個 Token 最多只能減輕 1 個對應顏色的減輕標誌！）
 * 嚴格遵守官方 Eternal Ver.17.0 規則：
 * - 多色卡若只有 1 個標誌，只能作為其中 1 種顏色減輕 1 點，不可重複計算。
 * - 合體卡若持有 0 標誌則不提供減輕；若持有 1 標誌則額外提供 1 個獨立標誌 Token。
 * - 無色化（「色を無いものとして扱う」）靈魂卡不提供有色減輕標誌。
 */
export function getFieldSymbolTokens(
  player: Pick<PlayerState, 'field' | 'nexuses'>,
  catalog: CardCatalog
): SymbolToken[] {
  const tokens: SymbolToken[] = [];

  for (const unit of player.field) {
    const card = catalog[unit.cardId];
    if (!card) continue;
    const unitColors = getUnitColors(unit, catalog);

    const baseSym = card.symbols + unit.tempSymbolsTurn + getExtraPassiveSymbols(unit, catalog, player);
    for (let i = 0; i < baseSym; i++) {
      if (unitColors.length > 0) {
        tokens.push({ colors: unitColors, sourceUid: unit.uid });
      }
    }

    if (!unit.tempColorlessBattle) {
      for (const b of getAttachedBraves(unit)) {
        const bCard = catalog[b.cardId];
        if (bCard && bCard.symbols > 0 && bCard.colors.length > 0) {
          for (let i = 0; i < bCard.symbols; i++) {
            tokens.push({ colors: bCard.colors, sourceUid: b.uid });
          }
        }
      }
    }
  }

  for (const nex of player.nexuses) {
    const card = catalog[nex.cardId];
    if (!card) continue;
    let extra = 0;
    for (const { clause } of getActiveNexusClauses(nex, catalog)) {
      if (clause.timingTags.length === 0 && /シンボルを1つ追加/.test(clause.body)) {
        extra += 1;
      }
    }
    const symCount = card.symbols + extra;
    for (let i = 0; i < symCount; i++) {
      if (card.colors.length > 0) {
        tokens.push({ colors: card.colors, sourceUid: nex.uid });
      }
    }
  }

  return tokens;
}

function getExtraPassiveSymbols(
  unit: FieldUnit,
  catalog: CardCatalog,
  ownerState?: Pick<PlayerState, 'field' | 'nexuses'>
): number {
  let bonus = 0;
  const unitCard = catalog[unit.cardId];
  for (const { clause } of getActiveUnitClauses(unit, catalog)) {
    if (clause.timingTags.length > 0) continue;
    if (
      /このスピリットに.*シンボル(?:を)?1つ(?:を)?追加|シンボルを1つ追加する/.test(clause.body) &&
      !/自分のスピリットすべてに/.test(clause.body)
    ) {
      bonus += 1;
    }
  }
  // 支援友軍光環追加標誌（如 BS13-X04 合體 Lv3：系統：「光導」/「星魂」を持つ自分のスピリットすべてに白のシンボル1つを追加する）
  if (ownerState && unitCard) {
    for (const ally of ownerState.field) {
      for (const { clause } of getActiveUnitClauses(ally, catalog)) {
        if (clause.timingTags.length > 0) continue;
        if (/を持つ自分のスピリットすべてに.*シンボル1つを追加する/.test(clause.body)) {
          const sysMatches = [...clause.body.matchAll(/「([^」]+)」/g)].map((m) => m[1]);
          if (sysMatches.length === 0 || sysMatches.some((s) => unitCard.systemsJa.includes(s))) {
            bonus += 1;
          }
        }
      }
    }
  }
  return bonus;
}

/**
 * 統計玩家場地各屬性可提供的標誌數量（供 UI 顯示）
 */
export function getFieldSymbols(
  player: Pick<PlayerState, 'field' | 'nexuses'>,
  catalog: CardCatalog
): Record<CardColor, number> {
  const counts: Record<CardColor, number> = {
    red: 0,
    purple: 0,
    green: 0,
    white: 0,
    yellow: 0,
    blue: 0,
  };
  for (const tok of getFieldSymbolTokens(player, catalog)) {
    for (const c of tok.colors) {
      counts[c] += 1;
    }
  }
  return counts;
}

/**
 * 依據官方規則（Eternal Ver.17.0 P.25-26）使用二分圖最大匹配精確計算費用減輕
 */
export function calculateReductionDetail(
  card: CardData,
  player: Pick<PlayerState, 'field' | 'nexuses'> & Partial<Pick<PlayerState, 'life' | 'trash'>>,
  catalog: CardCatalog
): ReductionDetail {
  const tokens = [...getFieldSymbolTokens(player, catalog)];

  // 支援 BS10-X05 墮天神龍維納・路西法：手札にあるこのスピリットカードは、自分のトラッシュにあるカードのシンボルでも召喚コストを軽減できる
  const cardText = card.effectsJa.join('\n');
  if (/自分のトラッシュにあるカードのシンボルでも召喚コストを軽減できる/.test(cardText) && player.trash) {
    for (const inst of player.trash) {
      const tc = catalog[inst.cardId];
      if (tc && tc.symbols > 0 && tc.colors.length > 0) {
        for (let i = 0; i < tc.symbols; i++) {
          tokens.push({ colors: tc.colors, sourceUid: inst.uid });
        }
      }
    }
  }

  // 支援 BS11-X03 星騎士赫拉克勒斯Ω：自分のライフが3以下の間、手札にあるこのスピリットカードのコストを4にする
  let effectiveBaseCost = card.cost;
  const lifeCostOverride = cardText.match(/自分のライフが(\d+)以下の間、手札にあるこのスピリットカードのコストを(\d+)にする/);
  if (lifeCostOverride && player.life !== undefined && player.life <= Number(lifeCostOverride[1])) {
    effectiveBaseCost = Number(lifeCostOverride[2]);
  }

  const symbolCounts = getFieldSymbols(player, catalog);

  if (card.reductions.length === 0 || tokens.length === 0) {
    return {
      baseCost: effectiveBaseCost,
      reducedBy: 0,
      actualCost: effectiveBaseCost,
      matchedIndices: [],
      symbolCounts,
    };
  }

  const R = card.reductions.length;
  const T = tokens.length;
  const matchRight = new Array<number>(T).fill(-1);

  const canMatch = (rIdx: number, tIdx: number): boolean => {
    const req = card.reductions[rIdx];
    if (req === 'any') return true;
    return tokens[tIdx].colors.includes(req);
  };

  const dfs = (rIdx: number, visited: boolean[]): boolean => {
    for (let t = 0; t < T; t++) {
      if (visited[t] || !canMatch(rIdx, t)) continue;
      visited[t] = true;
      if (matchRight[t] === -1 || dfs(matchRight[t], visited)) {
        matchRight[t] = rIdx;
        return true;
      }
    }
    return false;
  };

  const matchedIndices: number[] = [];
  for (let r = 0; r < R; r++) {
    const visited = new Array<boolean>(T).fill(false);
    if (dfs(r, visited)) {
      matchedIndices.push(r);
    }
  }

  const reducedBy = Math.min(effectiveBaseCost, matchedIndices.length);
  return {
    baseCost: effectiveBaseCost,
    reducedBy,
    actualCost: Math.max(0, effectiveBaseCost - reducedBy),
    matchedIndices,
    symbolCounts,
  };
}

export function calculateActualCost(
  card: CardData,
  player: Pick<PlayerState, 'field' | 'nexuses'> & Partial<Pick<PlayerState, 'life' | 'trash'>>,
  catalog: CardCatalog
): number {
  return calculateReductionDetail(card, player, catalog).actualCost;
}

/**
 * 計算靈魂卡目前的合計標誌數（對對手生命值傷害量，含雙重合體標誌加算）
 */
export function getUnitSymbols(
  unit: FieldUnit,
  catalog: CardCatalog,
  ownerState?: Pick<PlayerState, 'field' | 'nexuses'>
): number {
  const base = catalog[unit.cardId]?.symbols ?? 1;
  let braveSym = 0;
  for (const b of getAttachedBraves(unit)) {
    braveSym += catalog[b.cardId]?.symbols ?? 0;
  }
  const passiveBonus = getExtraPassiveSymbols(unit, catalog, ownerState);
  return Math.max(0, base + braveSym + passiveBonus + unit.tempSymbolsTurn);
}

/**
 * 計算來自自己場地所有靈魂卡／核心卡的常駐 BP 加成（支援系統、顏色、回合/攻擊階段條件）
 */
export function getContinuousAuraBpBonus(
  unit: FieldUnit,
  ownerState: Pick<PlayerState, 'field' | 'nexuses'> | undefined,
  catalog: CardCatalog,
  context?: { activePlayer: PlayerIndex; phase: GameState['phase'] }
): number {
  if (!ownerState) return 0;
  const unitCard = catalog[unit.cardId];
  if (!unitCard) return 0;
  const unitColors = getUnitColors(unit, catalog);

  let bonus = 0;
  const checkClause = (clause: EffectClause, isSelfCard: boolean) => {
    const bpMatch = clause.body.match(/BP[+＋](\d+)/);
    if (!bpMatch) return;
    if (
      clause.isFlash ||
      clause.isMain ||
      clause.timingTags.some((t) => /召喚時|アタック時|ブロック時|破壊時|配置時|バトル時/.test(t))
    ) {
      return;
    }
    if (context && clause.timingTags.length > 0) {
      const isOwnTurn = context.activePlayer === unit.owner;
      const inAttack = context.phase === 'attack';
      const tags = clause.timingTags.join(' ');
      if (tags.includes('自分のアタックステップ') && !(isOwnTurn && inAttack)) return;
      if (tags.includes('相手のアタックステップ') && !(!isOwnTurn && inAttack)) return;
      if (tags.includes('お互いのアタックステップ') && !inAttack) return;
      if (tags.includes('自分のターン') && !isOwnTurn) return;
      if (tags.includes('相手のターン') && isOwnTurn) return;
      if (tags.includes('自分のメインステップ') && !(isOwnTurn && context.phase === 'main')) return;
    }

    const amt = Number(bpMatch[1]);
    if (isSelfCard && /このスピリット(?:を|は).*BP[+＋]/.test(clause.body)) {
      bonus += amt;
      return;
    }
    if (/自分のスピリットすべて|系統：.*を持つ自分のスピリット/.test(clause.body)) {
      const sysMatches = [...clause.body.matchAll(/「([^」]+)」/g)].map((m) => m[1]);
      if (sysMatches.length > 0 && clause.body.includes('系統')) {
        const hasSys = sysMatches.some(
          (s) => unitCard.systemsJa.includes(s) || unitCard.systems.includes(s)
        );
        if (!hasSys) return;
      }
      const colMatch = clause.body.match(/自分の([赤紫緑白黄青紅綠黃藍])のスピリット/);
      if (colMatch) {
        const reqCol = JA_COLOR_TO_KEY[colMatch[1]];
        if (reqCol && !unitColors.includes(reqCol)) return;
      }
      bonus += amt;
    }
  };

  for (const ally of ownerState.field) {
    for (const { clause } of getActiveUnitClauses(ally, catalog)) {
      checkClause(clause, ally.uid === unit.uid);
    }
  }
  for (const nex of ownerState.nexuses) {
    for (const { clause } of getActiveNexusClauses(nex, catalog)) {
      checkClause(clause, false);
    }
  }
  return bonus;
}

/**
 * 計算靈魂卡目前的總 BP（含 Lv BP + 所有合體卡 BP+ + 場地常駐光環 BP + 回合/戰鬥暫時 BP）
 */
export function getUnitBP(
  unit: FieldUnit,
  catalog: CardCatalog,
  ownerState?: Pick<PlayerState, 'field' | 'nexuses'>,
  context?: { activePlayer: PlayerIndex; phase: GameState['phase'] }
): number {
  const card = catalog[unit.cardId];
  if (!card) return 0;
  const lv = getUnitLevel(unit, catalog);
  const row = card.levels.find((l) => l.lv === lv) ?? card.levels[0];
  let baseBp = row?.bp ?? 0;

  // BS10-X06 天蠍神騎：自分のスピリット状態のブレイヴすべてを Lv1BP7000 として扱う
  if (card.category === 'brave' && ownerState) {
    const hasScorpio = ownerState.field.some((ally) =>
      getActiveUnitClauses(ally, catalog).some(({ clause }) =>
        /自分のスピリット状態のブレイヴすべてを.*Lv1BP7000/.test(clause.body)
      )
    );
    if (hasScorpio && baseBp < 7000) baseBp = 7000;
  }

  let braveBp = 0;
  for (const b of getAttachedBraves(unit)) {
    braveBp += catalog[b.cardId]?.braveBp ?? 0;
  }
  const auraBp = getContinuousAuraBpBonus(unit, ownerState, catalog, context);
  return Math.max(0, baseBp + braveBp + auraBp + unit.tempBpTurn + unit.tempBpBattle);
}

const KEYWORD_MATCHERS: [string, RegExp][] = [
  ['超覺醒', /【超覚醒】|【超覺醒】/],
  ['覺醒', /【覚醒】|【覺醒】/],
  ['激突', /【激突】/],
  ['呪擊', /【呪撃】|【呪擊】/],
  ['不死', /【不死/],
  ['暴風', /【暴風/],
  ['神速', /【神速】/],
  ['重裝甲', /【重装甲|【重裝甲/],
  ['裝甲', /【装甲|【裝甲/],
  ['冰壁', /【氷壁|【冰壁/],
  ['聖命', /【聖命】/],
  ['粉砕', /【粉砕】|【粉碎】/],
  ['強襲', /【強襲/],
  ['光芒', /【光芒】/],
];

/**
 * 取得靈魂卡「目前 Lv 與合體狀態下真正生效」的關鍵字
 */
export function getUnitKeywords(
  unit: FieldUnit,
  catalog: CardCatalog,
  ownerState?: Pick<PlayerState, 'field' | 'nexuses'>
): string[] {
  const set = new Set<string>();
  const unitCard = catalog[unit.cardId];

  for (const { clause } of getActiveUnitClauses(unit, catalog)) {
    for (const [kw, re] of KEYWORD_MATCHERS) {
      if (re.test(clause.body)) set.add(kw);
    }
  }

  if (ownerState && unitCard) {
    const checkGrant = (clause: EffectClause) => {
      if (!/与える/.test(clause.body)) return;
      const sysMatches = [...clause.body.matchAll(/「([^」]+)」/g)].map((m) => m[1]);
      if (sysMatches.length > 0 && clause.body.includes('系統')) {
        const hasSys = sysMatches.some(
          (s) => unitCard.systemsJa.includes(s) || unitCard.systems.includes(s)
        );
        if (!hasSys) return;
      }
      for (const [kw, re] of KEYWORD_MATCHERS) {
        if (re.test(clause.body)) set.add(kw);
      }
    };
    for (const nex of ownerState.nexuses) {
      for (const { clause } of getActiveNexusClauses(nex, catalog)) checkGrant(clause);
    }
    for (const ally of ownerState.field) {
      for (const { clause } of getActiveUnitClauses(ally, catalog)) checkGrant(clause);
    }
  }

  for (const kw of unit.tempKeywordsTurn) {
    set.add(kw);
  }
  return Array.from(set);
}

/**
 * 檢查靈魂卡目前 Lv 是否持有對特定顏色的【裝甲】或【重裝甲】
 * （支援【重装甲：可変】、友軍賦予之裝甲如 BS11-X04、魔法暫時賦予之裝甲，且無色效果不觸發裝甲！）
 */
export function hasArmorAgainst(
  unit: FieldUnit,
  effectColors: CardColor[],
  catalog: CardCatalog,
  ownerState?: Pick<PlayerState, 'field' | 'nexuses'>
): boolean {
  if (effectColors.length === 0) return false;

  const sources: string[] = getActiveUnitClauses(unit, catalog).map((x) => x.clause.body);
  for (const kw of unit.tempKeywordsTurn) {
    sources.push(kw);
  }

  const unitCard = catalog[unit.cardId];
  if (ownerState && unitCard) {
    const collectGranted = (clause: EffectClause) => {
      if (!/与える/.test(clause.body) || !/装甲|裝甲/.test(clause.body)) return;
      const sysMatches = [...clause.body.matchAll(/「([^」]+)」/g)].map((m) => m[1]);
      if (sysMatches.length > 0 && clause.body.includes('系統')) {
        const hasSys = sysMatches.some(
          (s) => unitCard.systemsJa.includes(s) || unitCard.systems.includes(s)
        );
        if (!hasSys) return;
      }
      sources.push(clause.body);
    };
    for (const ally of ownerState.field) {
      for (const { clause } of getActiveUnitClauses(ally, catalog)) collectGranted(clause);
    }
    for (const nex of ownerState.nexuses) {
      for (const { clause } of getActiveNexusClauses(nex, catalog)) collectGranted(clause);
    }
  }

  const activeText = sources.join('\n');

  // BS12-X04 月光神龍：【重装甲：可変】（與此靈魂卡持有顏色相同之對手效果無效）
  if (/【(?:重装甲|重裝甲|装甲|裝甲)[：:]可変】/.test(activeText)) {
    const myColors = getUnitColors(unit, catalog);
    if (effectColors.some((c) => myColors.includes(c))) return true;
  }

  const colorMap: Record<CardColor, string[]> = {
    red: ['紅', '赤'],
    purple: ['紫'],
    green: ['綠', '緑'],
    white: ['白'],
    yellow: ['黃', '黄'],
    blue: ['藍', '青'],
  };

  const armorMatches = activeText.match(/【(?:重装甲|重裝甲|装甲|裝甲)[：:]([^】]+)】/g) ?? [];
  if (armorMatches.length === 0) return false;
  const armorSpec = armorMatches.join(' ');
  return effectColors.some((c) => colorMap[c].some((ch) => armorSpec.includes(ch)));
}

/**
 * 計算靈魂卡可同時合體的合體卡上限（一般為 1；BS13-X01 光龍騎神為 2；BS11-X02 暗黑諾瓦為 0）
 */
export function getMaxBraveCount(unit: FieldUnit, catalog: CardCatalog): number {
  const card = catalog[unit.cardId];
  if (!card || card.category !== 'spirit') return 0;
  for (const { clause } of getActiveUnitClauses(unit, catalog)) {
    if (/このスピリットは合体できない/.test(clause.body)) return 0;
    if (/ブレイヴ2つまでと合体できる/.test(clause.body)) return 2;
  }
  const raw = card.effectsJa.join('\n');
  if (/このスピリットは合体できない/.test(raw) && getUnitLevel(unit, catalog) <= 0) return 0;
  if (/ブレイヴ2つまでと合体できる/.test(raw) && getUnitLevel(unit, catalog) <= 0) return 2;
  return 1;
}

/**
 * 檢查靈魂卡自身的合體條件是否與特定合體卡相符（供合體驗證與離場／狀態變更自動分離檢查共用）
 */
export function checkSingleBraveCondition(
  braveCard: CardData,
  targetUnit: FieldUnit,
  catalog: CardCatalog
): { ok: boolean; reason?: string } {
  const targetCard = catalog[targetUnit.cardId];
  if (!targetCard || targetCard.category !== 'spirit') {
    return { ok: false, reason: '僅能與靈魂卡進行合體' };
  }

  // BS13-X05 麒麟星獸琳恩：このスピリットは、合体条件を無視して合体できる
  const ignoresCondition = getActiveUnitClauses(targetUnit, catalog).some(({ clause }) =>
    /合体条件を無視して合体できる/.test(clause.body)
  );
  if (ignoresCondition) return { ok: true };

  const condJa = (braveCard.braveConditionJa ?? '').trim();
  const condZh = (braveCard.braveCondition ?? '').trim();
  const cond = `${condJa} ${condZh}`;

  if (!condJa || condJa === 'なし') return { ok: true };

  // 1. 無效果記述之白板靈魂卡（如 BS10-061 等 6 張合體卡）
  if (/効果の記述を持たない|無效果記述/.test(cond)) {
    if (targetCard.effectsJa.length > 0) {
      return { ok: false, reason: '合體條件不符：僅能與沒有效果記述的靈魂卡合體' };
    }
    return { ok: true };
  }

  // 2. 費用條件：コストX以上 / コストX以下（使用目標靈魂卡本身的原始費用，官方規則 P.36）
  const costMinMatch = cond.match(/(?:コスト|費用)\s*(\d+)\s*以上/);
  if (costMinMatch) {
    const minCost = Number(costMinMatch[1]);
    if (targetCard.cost < minCost) {
      return { ok: false, reason: `合體條件不符：需要費用 ${minCost} 以上的靈魂卡` };
    }
  }

  const costMaxMatch = cond.match(/(?:コスト|費用)\s*(\d+)\s*以下/);
  if (costMaxMatch) {
    const maxCost = Number(costMaxMatch[1]);
    if (targetCard.cost > maxCost) {
      return { ok: false, reason: `合體條件不符：需要費用 ${maxCost} 以下的靈魂卡` };
    }
  }

  // 3. 屬性條件
  const targetColors = getUnitColors(targetUnit, catalog);
  const colorChecks: [RegExp, CardColor, string][] = [
    [/赤のスピリット|紅屬性/, 'red', '紅'],
    [/紫のスピリット|紫屬性/, 'purple', '紫'],
    [/緑のスピリット|綠屬性/, 'green', '綠'],
    [/白のスピリット|白屬性/, 'white', '白'],
    [/黄のスピリット|黃屬性/, 'yellow', '黃'],
    [/青のスピリット|藍屬性/, 'blue', '藍'],
  ];
  const matchedColorReqs = colorChecks.filter(([re]) => re.test(cond));
  if (matchedColorReqs.length > 0) {
    const okColor = matchedColorReqs.some(([, col]) => targetColors.includes(col));
    if (!okColor) {
      const names = matchedColorReqs.map(([, , n]) => n).join('/');
      return { ok: false, reason: `合體條件不符：需要${names}屬性靈魂卡` };
    }
  }

  // 4. 系統條件（修正支援「神星/光導/星魂」與「光導」等無引號系統字串！）
  let sysReqs = [...condJa.matchAll(/「([^」]+)」/g)].map((m) => m[1]);
  if (
    sysReqs.length === 0 &&
    !costMinMatch &&
    !costMaxMatch &&
    matchedColorReqs.length === 0 &&
    condJa.length > 0
  ) {
    sysReqs = condJa
      .replace(/^系統[：:]/, '')
      .split(/[/／・]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (sysReqs.length > 0) {
    const hasSys = sysReqs.some(
      (s) => targetCard.systemsJa.includes(s) || targetCard.systems.includes(s)
    );
    if (!hasSys) {
      return { ok: false, reason: `合體條件不符：需要系統「${sysReqs.join('／')}」的靈魂卡` };
    }
  }

  return { ok: true };
}

/**
 * 驗證合體卡是否可與目標靈魂卡進行合體（Eternal Ver.17.0 P.35-37，支援 BS13-X01 雙重合體與 BS11-X02 無法合體）
 */
export function canBraveCombine(
  braveCard: CardData,
  targetUnit: FieldUnit,
  catalog: CardCatalog
): { ok: boolean; reason?: string } {
  if (braveCard.category !== 'brave') {
    return { ok: false, reason: '此卡並非合體卡' };
  }
  const targetCard = catalog[targetUnit.cardId];
  if (!targetCard || targetCard.category !== 'spirit') {
    return { ok: false, reason: '僅能與靈魂卡進行合體' };
  }

  const maxBraves = getMaxBraveCount(targetUnit, catalog);
  if (maxBraves <= 0) {
    return { ok: false, reason: '此靈魂卡持有「無法合體」限制' };
  }
  const currentBraves = getAttachedBraves(targetUnit);
  if (currentBraves.length >= maxBraves) {
    return {
      ok: false,
      reason:
        maxBraves === 2
          ? '此靈魂卡已合體 2 張合體卡，達到上限'
          : '此靈魂卡已經合體，無法再合體另一張合體卡',
    };
  }

  return checkSingleBraveCondition(braveCard, targetUnit, catalog);
}

/**
 * 計算玩家可動用於「支付費用／移動能量」的能量總數
 * （嚴格排除受到「無法移除能量」保護的靈魂卡，例如 BS10-X01 幻羅星龍，並支援直接合體時保留合體對象 Lv1 能量！）
 */
export function getTotalPayableCores(
  player: PlayerState,
  catalog?: CardCatalog,
  state?: GameState,
  preserveLv1UnitUid?: string
): number {
  let total = player.reserve;
  for (const u of player.field) {
    if (catalog && hasCoreRemovalImmunity(u, catalog, state, { byOwner: true })) {
      continue;
    }
    if (preserveLv1UnitUid && u.uid === preserveLv1UnitUid && catalog) {
      const lv1 = catalog[u.cardId]?.levels[0]?.core ?? 1;
      total += Math.max(0, u.cores - lv1);
    } else {
      total += u.cores;
    }
  }
  for (const n of player.nexuses) total += n.cores;
  return total;
}

/**
 * 驗證牌組是否符合 Eternal Ver.17.0 官方規則（40張以上、同名最多3張）
 */
export function validateDeck(
  deck: DeckList,
  catalog: CardCatalog
): { valid: boolean; totalCards: number; errors: string[] } {
  const errors: string[] = [];
  let totalCards = 0;
  const countByName = new Map<string, number>();

  for (const entry of deck.cards) {
    if (entry.count <= 0) continue;
    const card = catalog[entry.cardId];
    if (!card) {
      errors.push(`找不到卡牌編號：${entry.cardId}`);
      continue;
    }
    totalCards += entry.count;
    const key = card.nameJa || card.name;
    const next = (countByName.get(key) ?? 0) + entry.count;
    countByName.set(key, next);
    if (next > 3) {
      errors.push(`同名卡牌「${card.name}」最多只能放入 3 張（目前 ${next} 張）`);
    }
  }

  if (totalCards < 40) {
    errors.push(`牌組必須為 40 張以上（目前 ${totalCards} 張）`);
  }

  return { valid: errors.length === 0, totalCards, errors };
}
