import {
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
 * 將卡牌的日文效果段落精確拆解為獨立的 EffectClause，
 * 解決同一段落包含多個 ［Lv...］、混合半全形括號、以及 【合体時】［Lv3］ 等順序問題。
 */
export function parseCardClauses(card: CardData): EffectClause[] {
  const sourceLines = card.effectsJa.length > 0 ? card.effectsJa : card.effects;
  const clauses: EffectClause[] = [];

  for (const para of sourceLines) {
    if (!para || !para.trim()) continue;
    // 在下一個獨立效果起始標籤前切分（保留該標籤）
    const normalized = para.replace(/\r\n/g, '\n');
    const chunks = normalized
      .split(/(?=(?:【合体時】|《合体時》|【合體中】)?\s*[\[［](?:Lv\d|メイン|フラッシュ|主要|靈動))/g)
      .map((s) => s.trim())
      .filter(Boolean);

    for (const chunk of chunks) {
      // 忽略純《合体条件》行
      if (/^《合[体體][条條]件[：:]/.test(chunk) && chunk.length < 36) continue;

      const requiresBrave = /(?:《合体時》|【合体時】|【合体中】|【合體中】|《合體時》)/.test(chunk);

      // 解析 Lv 條件（允許出現在【合体時】之後，且支援半形/全形混用）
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
  if (fromAttachedBrave) {
    if (!clause.requiresBrave) return false;
  } else {
    if (clause.requiresBrave && !unit.brave) return false;
    if (clause.levels && !clause.levels.includes(currentLv)) return false;
  }
  return true;
}

/**
 * 取得靈魂卡／合體靈魂卡目前啟用中的所有效果條款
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
  if (unit.brave) {
    const bCard = catalog[unit.brave.cardId];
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
 * 計算靈魂卡目前的合計費用（含合體卡費用加算）
 */
export function getUnitCost(unit: FieldUnit, catalog: CardCatalog): number {
  const base = catalog[unit.cardId]?.cost ?? 0;
  const braveCost = unit.brave ? catalog[unit.brave.cardId]?.cost ?? 0 : 0;
  return base + braveCost;
}

/**
 * 計算靈魂卡目前的有效顏色（含合體卡追加顏色，以及「〜のスピリットとしても扱う」常駐效果）
 */
export function getUnitColors(unit: FieldUnit, catalog: CardCatalog): CardColor[] {
  const set = new Set<CardColor>(catalog[unit.cardId]?.colors ?? []);
  if (unit.brave) {
    for (const c of catalog[unit.brave.cardId]?.colors ?? []) {
      set.add(c);
    }
  }
  // 檢查常駐「〜のスピリットとしても扱う」效果
  for (const { clause } of getActiveUnitClauses(unit, catalog)) {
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
 * 檢查指定靈魂卡是否受到「無法移除能量」保護（如 BS10-X01 幻羅星龍）
 */
export function hasCoreRemovalImmunity(unit: FieldUnit, catalog: CardCatalog): boolean {
  for (const { clause } of getActiveUnitClauses(unit, catalog)) {
    if (/コア(?:は|を)?取り除くことはできない/.test(clause.body)) {
      return true;
    }
  }
  return false;
}

/**
 * 檢查指定靈魂卡是否為「無法阻擋」
 */
export function unitCannotBlock(unit: FieldUnit, catalog: CardCatalog): boolean {
  for (const { clause } of getActiveUnitClauses(unit, catalog)) {
    if (clause.timingTags.length > 0) continue;
    if (/相手のスピリットをブロックできない|ブロックできない/.test(clause.body)) {
      return true;
    }
  }
  return false;
}

/**
 * 收集玩家場地上所有獨立的標誌 Token（每個 Token 最多只能減輕 1 個對應顏色的減輕標誌！）
 * 嚴格遵守官方 Eternal Ver.17.0 規則：
 * - 多色卡若只有 1 個標誌，只能作為其中 1 種顏色減輕 1 點，不可重複計算。
 * - 合體卡若持有 0 標誌則不提供減輕；若持有 1 標誌則額外提供 1 個獨立標誌 Token。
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

    // 靈魂卡本身（或靈魂狀態合體卡）的標誌數
    const baseSym = card.symbols + unit.tempSymbolsTurn + getExtraPassiveSymbols(unit, catalog);
    for (let i = 0; i < baseSym; i++) {
      if (unitColors.length > 0) {
        tokens.push({ colors: unitColors, sourceUid: unit.uid });
      }
    }

    // 合體卡追加標誌（0 標誌合體卡不會產生 Token！）
    if (unit.brave) {
      const bCard = catalog[unit.brave.cardId];
      if (bCard && bCard.symbols > 0) {
        for (let i = 0; i < bCard.symbols; i++) {
          tokens.push({ colors: bCard.colors, sourceUid: unit.brave.uid });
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

function getExtraPassiveSymbols(unit: FieldUnit, catalog: CardCatalog): number {
  let bonus = 0;
  for (const { clause } of getActiveUnitClauses(unit, catalog)) {
    if (clause.timingTags.length > 0) continue;
    if (/このスピリットに.*シンボルを1つ追加|シンボルを1つ追加する/.test(clause.body)) {
      bonus += 1;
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
 * 依據官方規則（Eternal Ver.17.0 P.25-26）使用二分圖最大匹配精確計算費用減輕：
 * - 每個場地標誌最多減輕 1 個同色減輕標誌
 * - 多色標誌可靈活對應其中任一顏色，絕不重複計算且保證給出最大合法減輕量
 */
export function calculateReductionDetail(
  card: CardData,
  player: Pick<PlayerState, 'field' | 'nexuses'>,
  catalog: CardCatalog
): ReductionDetail {
  const tokens = getFieldSymbolTokens(player, catalog);
  const symbolCounts = getFieldSymbols(player, catalog);

  if (card.reductions.length === 0 || tokens.length === 0) {
    return {
      baseCost: card.cost,
      reducedBy: 0,
      actualCost: card.cost,
      matchedIndices: [],
      symbolCounts,
    };
  }

  // Maximum bipartite matching: left = reductions[0..R-1], right = tokens[0..T-1]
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

  const reducedBy = Math.min(card.cost, matchedIndices.length);
  return {
    baseCost: card.cost,
    reducedBy,
    actualCost: Math.max(0, card.cost - reducedBy),
    matchedIndices,
    symbolCounts,
  };
}

export function calculateActualCost(
  card: CardData,
  player: Pick<PlayerState, 'field' | 'nexuses'>,
  catalog: CardCatalog
): number {
  return calculateReductionDetail(card, player, catalog).actualCost;
}

/**
 * 計算靈魂卡目前的合計標誌數（對對手生命值傷害量）
 */
export function getUnitSymbols(unit: FieldUnit, catalog: CardCatalog): number {
  const base = catalog[unit.cardId]?.symbols ?? 1;
  const braveSym = unit.brave ? catalog[unit.brave.cardId]?.symbols ?? 0 : 0;
  const passiveBonus = getExtraPassiveSymbols(unit, catalog);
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
    // 排除一次性觸發時機（召喚時／攻擊時／阻擋時／破壞時／靈動）
    if (
      clause.isFlash ||
      clause.isMain ||
      clause.timingTags.some((t) => /召喚時|アタック時|ブロック時|破壊時|配置時|バトル時/.test(t))
    ) {
      return;
    }
    // 檢查階段／回合條件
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
    // 自身常駐強化
    if (isSelfCard && /このスピリット(?:を|は).*BP[+＋]/.test(clause.body)) {
      bonus += amt;
      return;
    }
    // 全體或系統/屬性光環強化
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
 * 計算靈魂卡目前的總 BP（含 Lv BP + 合體卡 BP+ + 場地常駐光環 BP + 回合/戰鬥暫時 BP）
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
  const baseBp = row?.bp ?? 0;
  const braveBp = unit.brave ? catalog[unit.brave.cardId]?.braveBp ?? 0 : 0;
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
 * 取得靈魂卡「目前 Lv 與合體狀態下真正生效」的關鍵字（含核心卡賦予的關鍵字，如灼熱之谷 Lv2 賦予【覺醒】！）
 */
export function getUnitKeywords(
  unit: FieldUnit,
  catalog: CardCatalog,
  ownerState?: Pick<PlayerState, 'field' | 'nexuses'>
): string[] {
  const set = new Set<string>();
  const unitCard = catalog[unit.cardId];

  // 1. 僅從「目前 Lv 生效中」的條款萃取關鍵字（例如 ［Lv2-Lv3］【激突】在 Lv1 不會生效！）
  for (const { clause } of getActiveUnitClauses(unit, catalog)) {
    for (const [kw, re] of KEYWORD_MATCHERS) {
      if (re.test(clause.body)) set.add(kw);
    }
  }

  // 2. 檢查己方核心卡與友方靈魂卡賦予的關鍵字（如 BS10-081 灼熱之谷 Lv2 賦予星龍/神星【覺醒】）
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
 */
export function hasArmorAgainst(
  unit: FieldUnit,
  effectColors: CardColor[],
  catalog: CardCatalog
): boolean {
  const activeText = getActiveUnitClauses(unit, catalog)
    .map((x) => x.clause.body)
    .join('\n');

  const colorMap: Record<CardColor, string[]> = {
    red: ['紅', '赤'],
    purple: ['紫'],
    green: ['綠', '緑'],
    white: ['白'],
    yellow: ['黃', '黄'],
    blue: ['藍', '青'],
  };

  const armorMatches = activeText.match(/【(?:重装甲|重裝甲|装甲|裝甲)：([^】]+)】/g) ?? [];
  if (armorMatches.length === 0) return false;
  const armorSpec = armorMatches.join(' ');
  return effectColors.some((c) => colorMap[c].some((ch) => armorSpec.includes(ch)));
}

/**
 * 驗證合體卡是否滿足與目標靈魂卡合體的條件（Eternal Ver.17.0 P.35-37）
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
  if (targetUnit.brave) {
    return { ok: false, reason: '此靈魂卡已經合體，無法再合體另一張合體卡' };
  }

  const condJa = braveCard.braveConditionJa ?? '';
  const condZh = braveCard.braveCondition ?? '';
  const cond = `${condJa} ${condZh}`;

  // 特殊合體條件：無效果記述之白板靈魂卡（如 BS10-061 劍鎧龍）
  if (/効果の記述を持たない|無效果記述/.test(cond)) {
    if (targetCard.effectsJa.length > 0) {
      return { ok: false, reason: '合體條件不符：僅能與沒有效果記述的靈魂卡合體' };
    }
  }

  // Cost condition: コストX以上 / 費用X以上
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

  // Color condition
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

  // System condition
  const sysMatches = [...condJa.matchAll(/「([^」]+)」/g)].map((m) => m[1]);
  if (sysMatches.length > 0 && condJa.includes('系統')) {
    const hasSys = sysMatches.some((s) => targetCard.systemsJa.includes(s));
    if (!hasSys) {
      return { ok: false, reason: `合體條件不符：需要系統「${sysMatches.join('／')}」的靈魂卡` };
    }
  }

  return { ok: true };
}

/**
 * 計算玩家可動用於「支付費用」的能量總數（預備區＋場地上靈魂卡與核心卡上的能量）
 */
export function getTotalPayableCores(player: PlayerState): number {
  let total = player.reserve;
  for (const u of player.field) total += u.cores;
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
