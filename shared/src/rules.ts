import {
  CardColor,
  CardData,
  DeckList,
  FieldNexus,
  FieldUnit,
  PlayerState,
} from './types.js';

export type CardCatalog = Record<string, CardData>;

/**
 * 計算玩家場地上各屬性的標誌數量（包含靈魂卡、合體卡追加標誌、核心卡）
 */
export function getFieldSymbols(
  player: PlayerState,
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

  for (const unit of player.field) {
    const card = catalog[unit.cardId];
    if (card && card.symbols > 0) {
      for (const c of card.colors) {
        counts[c] += card.symbols;
      }
    }
    if (unit.brave) {
      const bCard = catalog[unit.brave.cardId];
      if (bCard && bCard.symbols > 0) {
        for (const c of bCard.colors) {
          counts[c] += bCard.symbols;
        }
      }
    }
  }

  for (const nex of player.nexuses) {
    const card = catalog[nex.cardId];
    if (card && card.symbols > 0) {
      for (const c of card.colors) {
        counts[c] += card.symbols;
      }
    }
  }

  return counts;
}

/**
 * 依據官方規則（Eternal Ver.17.0 P.25-26）計算實際需支付之費用
 * 每個減輕標誌最多減輕 1 點，同色標誌對應減輕，最終最低為 0。
 */
export function calculateActualCost(
  card: CardData,
  player: PlayerState,
  catalog: CardCatalog
): number {
  const available = { ...getFieldSymbols(player, catalog) };
  let reduced = 0;

  for (const red of card.reductions) {
    if (red === 'any') {
      const anyColor = (Object.keys(available) as CardColor[]).find((c) => available[c] > 0);
      if (anyColor) {
        available[anyColor] -= 1;
        reduced += 1;
      }
    } else if (available[red] > 0) {
      available[red] -= 1;
      reduced += 1;
    }
  }

  return Math.max(0, card.cost - reduced);
}

/**
 * 計算靈魂卡或靈魂狀態合體卡目前的 Lv
 * 若能量低於 Lv1 所需則回傳 0（應消滅）。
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
 * 計算核心卡目前的 Lv（核心卡無能量時維持 Lv1）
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
 * 計算靈魂卡目前的合計顏色（含合體卡屬性追加）
 */
export function getUnitColors(unit: FieldUnit, catalog: CardCatalog): CardColor[] {
  const set = new Set<CardColor>(catalog[unit.cardId]?.colors ?? []);
  if (unit.brave) {
    for (const c of catalog[unit.brave.cardId]?.colors ?? []) {
      set.add(c);
    }
  }
  return Array.from(set);
}

/**
 * 計算靈魂卡目前的合計標誌數（對生命值傷害量）
 */
export function getUnitSymbols(unit: FieldUnit, catalog: CardCatalog): number {
  const base = catalog[unit.cardId]?.symbols ?? 1;
  const braveSym = unit.brave ? catalog[unit.brave.cardId]?.symbols ?? 0 : 0;
  return Math.max(0, base + braveSym + unit.tempSymbolsTurn);
}

/**
 * 計算靈魂卡目前的總 BP（含 Lv BP + 合體卡 BP+ + 回合/戰鬥暫時 BP 加減）
 */
export function getUnitBP(unit: FieldUnit, catalog: CardCatalog): number {
  const card = catalog[unit.cardId];
  if (!card) return 0;
  const lv = getUnitLevel(unit, catalog);
  const row = card.levels.find((l) => l.lv === lv) ?? card.levels[0];
  const baseBp = row?.bp ?? 0;
  const braveBp = unit.brave ? catalog[unit.brave.cardId]?.braveBp ?? 0 : 0;
  return Math.max(0, baseBp + braveBp + unit.tempBpTurn + unit.tempBpBattle);
}

/**
 * 取得靈魂卡目前所有啟用中的關鍵字（含自身關鍵字、合體卡【合體中】關鍵字、回合暫時賦予關鍵字）
 */
export function getUnitKeywords(unit: FieldUnit, catalog: CardCatalog): string[] {
  const set = new Set<string>();
  const card = catalog[unit.cardId];
  if (card) {
    for (const kw of card.keywords) set.add(kw);
  }
  if (unit.brave) {
    const bCard = catalog[unit.brave.cardId];
    if (bCard) {
      for (const kw of bCard.keywords) set.add(kw);
    }
  }
  for (const kw of unit.tempKeywordsTurn) {
    set.add(kw);
  }
  return Array.from(set);
}

/**
 * 檢查合體靈魂卡是否擁有對特定顏色的【裝甲】或【重裝甲】
 */
export function hasArmorAgainst(
  unit: FieldUnit,
  effectColors: CardColor[],
  catalog: CardCatalog
): boolean {
  const card = catalog[unit.cardId];
  const braveCard = unit.brave ? catalog[unit.brave.cardId] : null;
  const text = [
    ...(card?.effects ?? []),
    ...(card?.effectsJa ?? []),
    ...(braveCard?.effects ?? []),
    ...(braveCard?.effectsJa ?? []),
  ].join('\n');

  const colorMap: Record<CardColor, string[]> = {
    red: ['紅', '赤'],
    purple: ['紫'],
    green: ['綠', '緑'],
    white: ['白'],
    yellow: ['黃', '黄'],
    blue: ['藍', '青'],
  };

  const armorMatches = text.match(/【(?:重装甲|重裝甲|装甲|裝甲)：([^】]+)】/g) ?? [];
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

  // Color condition: 赤/紫/緑/白/黄/青のスピリット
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
    const okColor = matchedColorReqs.some(([, col]) => targetCard.colors.includes(col));
    if (!okColor) {
      const names = matchedColorReqs.map(([, , n]) => n).join('/');
      return { ok: false, reason: `合體條件不符：需要${names}屬性靈魂卡` };
    }
  }

  // System condition: 系統：「XXX」
  const sysMatches = [...condJa.matchAll(/「([^」]+)」/g)].map((m) => m[1]);
  if (sysMatches.length > 0 && condJa.includes('系統')) {
    const hasSys = sysMatches.some((s) => targetCard.systemsJa.includes(s));
    if (!hasSys) {
      return { ok: false, reason: `合體條件不符：需要對應系統的靈魂卡` };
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
