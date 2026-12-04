import React, { useMemo, useState } from 'react';
import {
  CATEGORY_LABELS_ZH,
  COLOR_LABELS_ZH,
  type CardCategory,
  type CardColor,
  type CardData,
  type SetInfo,
} from '@bs-web/shared';
import { Sparkles } from 'lucide-react';
import { CardInspector } from './CardInspector';
import { assetUrl } from '../utils/assetUrl';

interface CardEncyclopediaProps {
  cards: CardData[];
  sets: SetInfo[];
}

export const CardEncyclopedia: React.FC<CardEncyclopediaProps> = ({ cards, sets }) => {
  const [query, setQuery] = useState('');
  const [setFilter, setSetFilter] = useState('ALL');
  const [colorFilter, setColorFilter] = useState<'ALL' | CardColor>('ALL');
  const [catFilter, setCatFilter] = useState<'ALL' | CardCategory>('ALL');
  const [onlyZodiacX, setOnlyZodiacX] = useState(false);
  const [selected, setSelected] = useState<CardData | null>(null);
  const [limit, setLimit] = useState(60);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return cards.filter((c) => {
      if (onlyZodiacX && !(c.rarity === 'X' && ['BS10', 'BS11', 'BS12', 'BS13'].includes(c.setCode))) {
        return false;
      }
      if (setFilter !== 'ALL' && c.setCode !== setFilter) return false;
      if (colorFilter !== 'ALL' && !c.colors.includes(colorFilter)) return false;
      if (catFilter !== 'ALL' && c.category !== catFilter) return false;
      if (q) {
        const hay = `${c.id} ${c.name} ${c.nameJa} ${c.systems.join(' ')} ${c.keywords.join(' ')} ${c.effects.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [cards, query, setFilter, colorFilter, catFilter, onlyZodiacX]);

  return (
    <div className="page-container">
      <div className="panel-header" style={{ marginBottom: 16 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 900 }}>官方卡牌圖鑑（BS01 ～ BS13 十二星座篇）</h1>
          <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 4 }}>
            共收錄 {cards.length} 張官方卡牌與高清卡圖，支援卡號、繁中／日文名稱、系統與關鍵字即時檢索。
          </div>
        </div>
        <button
          type="button"
          className={`btn ${onlyZodiacX ? 'btn-primary' : ''}`}
          onClick={() => {
            setOnlyZodiacX((v) => !v);
            setLimit(60);
          }}
        >
          <Sparkles size={15} /> {onlyZodiacX ? '顯示全部卡牌' : '十二星座篇 X 稀有專區'}
        </button>
      </div>

      <div className="filter-bar">
        <input
          className="input"
          placeholder="搜尋卡名、卡號（如 BS13-X01）、系統或關鍵字（激突、超覺醒）..."
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setLimit(60);
          }}
        />
        <select
          className="select"
          value={setFilter}
          onChange={(e) => {
            setSetFilter(e.target.value);
            setLimit(60);
          }}
        >
          <option value="ALL">全部彈數（17彈）</option>
          {sets.map((s) => (
            <option key={s.code} value={s.code}>
              {s.nameZh}
            </option>
          ))}
        </select>
        <select
          className="select"
          value={colorFilter}
          onChange={(e) => setColorFilter(e.target.value as 'ALL' | CardColor)}
        >
          <option value="ALL">全部屬性</option>
          {(['red', 'purple', 'green', 'white', 'yellow', 'blue'] as CardColor[]).map((c) => (
            <option key={c} value={c}>
              {COLOR_LABELS_ZH[c]}屬性
            </option>
          ))}
        </select>
        <select
          className="select"
          value={catFilter}
          onChange={(e) => setCatFilter(e.target.value as 'ALL' | CardCategory)}
        >
          <option value="ALL">全部種類</option>
          {(['spirit', 'brave', 'nexus', 'magic'] as CardCategory[]).map((cat) => (
            <option key={cat} value={cat}>
              {CATEGORY_LABELS_ZH[cat]}
            </option>
          ))}
        </select>
        <div className="stat-chip" style={{ justifyContent: 'center' }}>
          符合條件：{filtered.length} 張
        </div>
      </div>

      <div className="catalog-layout">
        <div>
          <div className="card-grid">
            {filtered.slice(0, limit).map((card) => (
              <div
                key={card.id}
                className="catalog-card"
                onClick={() => setSelected(card)}
              >
                <img
                  src={card.image}
                  alt={card.name}
                  loading="lazy"
                  onError={(e) => {
                    (e.currentTarget as HTMLImageElement).src = assetUrl('/cards/back.webp');
                  }}
                />
                <div className="catalog-card-meta">
                  <div className="catalog-card-name" title={card.name}>
                    {card.name}
                  </div>
                  <div className="catalog-card-sub">
                    <span>{card.id}</span>
                    <span>費用 {card.cost}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {filtered.length > limit && (
            <div style={{ textAlign: 'center', marginTop: 20 }}>
              <button
                type="button"
                className="btn"
                onClick={() => setLimit((n) => n + 60)}
              >
                載入更多卡牌（已顯示 {limit} / {filtered.length}）
              </button>
            </div>
          )}
        </div>

        <div className="panel" style={{ padding: 0, position: 'sticky', top: 76 }}>
          <CardInspector card={selected ?? filtered[0] ?? null} />
        </div>
      </div>
    </div>
  );
};
