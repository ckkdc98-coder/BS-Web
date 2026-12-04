import React, { useMemo, useState } from 'react';
import {
  CATEGORY_LABELS_ZH,
  COLOR_LABELS_ZH,
  validateDeck,
  type CardCatalog,
  type CardCategory,
  type CardColor,
  type CardData,
  type DeckList,
  type SetInfo,
} from '@bs-web/shared';
import { CheckCircle2, Copy, Download, Plus, Save, Trash2, Upload } from 'lucide-react';
import { CardInspector } from './CardInspector';
import { assetUrl } from '../utils/assetUrl';

interface DeckBuilderViewProps {
  cards: CardData[];
  catalog: CardCatalog;
  sets: SetInfo[];
  starterDecks: DeckList[];
  customDecks: DeckList[];
  onSaveDeck: (deck: DeckList) => void;
  onDeleteDeck: (deckId: string) => void;
}

export const DeckBuilderView: React.FC<DeckBuilderViewProps> = ({
  cards,
  catalog,
  sets,
  starterDecks,
  customDecks,
  onSaveDeck,
  onDeleteDeck,
}) => {
  const [editingId, setEditingId] = useState<string>(`custom_${Date.now()}`);
  const [deckName, setDeckName] = useState<string>('我的星座編原創牌組');
  const [entries, setEntries] = useState<{ cardId: string; count: number }[]>(
    starterDecks[0]?.cards.map((c) => ({ ...c })) ?? []
  );

  const [query, setQuery] = useState('');
  const [setFilter, setSetFilter] = useState('BS10');
  const [colorFilter, setColorFilter] = useState<'ALL' | CardColor>('ALL');
  const [catFilter, setCatFilter] = useState<'ALL' | CardCategory>('ALL');
  const [inspected, setInspected] = useState<CardData | null>(null);
  const [limit, setLimit] = useState(48);
  const [notice, setNotice] = useState<string | null>(null);

  const currentDeck: DeckList = useMemo(
    () => ({
      id: editingId,
      name: deckName.trim() || '未命名牌組',
      cards: entries,
    }),
    [editingId, deckName, entries]
  );

  const validation = useMemo(() => validateDeck(currentDeck, catalog), [currentDeck, catalog]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return cards.filter((c) => {
      if (setFilter !== 'ALL' && c.setCode !== setFilter) return false;
      if (colorFilter !== 'ALL' && !c.colors.includes(colorFilter)) return false;
      if (catFilter !== 'ALL' && c.category !== catFilter) return false;
      if (q) {
        const hay = `${c.id} ${c.name} ${c.nameJa} ${c.systems.join(' ')} ${c.keywords.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [cards, query, setFilter, colorFilter, catFilter]);

  const countOf = (cardId: string) => entries.find((e) => e.cardId === cardId)?.count ?? 0;

  const adjustCard = (cardId: string, delta: number) => {
    setEntries((prev) => {
      const idx = prev.findIndex((e) => e.cardId === cardId);
      if (idx === -1) {
        if (delta <= 0) return prev;
        return [...prev, { cardId, count: Math.min(3, delta) }];
      }
      const nextCount = prev[idx].count + delta;
      if (nextCount <= 0) return prev.filter((e) => e.cardId !== cardId);
      if (nextCount > 3) return prev;
      return prev.map((e, i) => (i === idx ? { ...e, count: nextCount } : e));
    });
  };

  const loadTemplate = (deck: DeckList, asCopy: boolean) => {
    setEditingId(asCopy ? `custom_${Date.now()}` : deck.id);
    setDeckName(asCopy ? `${deck.name}（改）` : deck.name);
    setEntries(deck.cards.map((c) => ({ ...c })));
    setNotice(`已載入牌組「${deck.name}」`);
  };

  const handleSave = () => {
    if (!validation.valid) {
      setNotice(validation.errors[0]);
      return;
    }
    onSaveDeck(currentDeck);
    setNotice(`已儲存牌組「${currentDeck.name}」，可於對戰大廳直接選用！`);
  };

  const handleExport = () => {
    navigator.clipboard?.writeText(JSON.stringify(currentDeck, null, 2));
    setNotice('已將牌組 JSON 複製至剪貼簿！');
  };

  const handleImport = () => {
    const raw = window.prompt('請貼上牌組 JSON 資料：');
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as DeckList;
      if (!Array.isArray(parsed.cards)) throw new Error('bad');
      setEditingId(`custom_${Date.now()}`);
      setDeckName(parsed.name || '匯入牌組');
      setEntries(parsed.cards.filter((x) => catalog[x.cardId] && x.count > 0));
      setNotice('成功匯入牌組！');
    } catch {
      setNotice('匯入失敗：JSON 格式不正確');
    }
  };

  // Cost curve
  const costCurve = useMemo(() => {
    const buckets = [0, 0, 0, 0, 0, 0]; // <=2, 3, 4, 5, 6, 7+
    const cats = { spirit: 0, brave: 0, nexus: 0, magic: 0 };
    for (const e of entries) {
      const c = catalog[e.cardId];
      if (!c) continue;
      cats[c.category] += e.count;
      const bIdx = c.cost <= 2 ? 0 : c.cost >= 7 ? 5 : c.cost - 2;
      buckets[bIdx] += e.count;
    }
    return { buckets, cats, max: Math.max(1, ...buckets) };
  }, [entries, catalog]);

  return (
    <div className="page-container">
      <div className="panel-header" style={{ marginBottom: 14 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 900 }}>牌組構築器（Eternal Ver.17.0 驗證）</h1>
          <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 3 }}>
            自由搭配 BS01～BS13 全 1,509 張官方卡牌；符合 40 張以上、同名最多 3 張即可於公網聯機與 AI 對戰使用。
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setEditingId(`custom_${Date.now()}`);
              setDeckName('新建星座牌組');
              setEntries([]);
            }}
          >
            <Plus size={14} /> 新建空白牌組
          </button>
          <button type="button" className="btn btn-sm" onClick={handleImport}>
            <Upload size={14} /> 匯入
          </button>
          <button type="button" className="btn btn-sm" onClick={handleExport}>
            <Download size={14} /> 匯出
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={handleSave}>
            <Save size={14} /> 儲存牌組
          </button>
        </div>
      </div>

      {notice && (
        <div
          style={{
            marginBottom: 14,
            padding: '9px 14px',
            borderRadius: 8,
            background: 'var(--gold-dim)',
            border: '1px solid var(--border-strong)',
            color: 'var(--gold-bright)',
            fontSize: 13,
            fontWeight: 600,
          }}
        >
          {notice}
        </div>
      )}

      {/* Quick Load Existing Decks */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
        <span style={{ fontSize: 12, color: 'var(--text-muted)', alignSelf: 'center' }}>快速載入：</span>
        {starterDecks.map((d) => (
          <button
            key={d.id}
            type="button"
            className="btn btn-xs"
            onClick={() => loadTemplate(d, true)}
          >
            <Copy size={11} /> {d.name.split('・')[0]}
          </button>
        ))}
        {customDecks.map((d) => (
          <span key={d.id} style={{ display: 'inline-flex', gap: 4 }}>
            <button
              type="button"
              className="btn btn-xs"
              style={{ borderColor: 'var(--gold)' }}
              onClick={() => loadTemplate(d, false)}
            >
              ★ {d.name}
            </button>
            <button
              type="button"
              className="btn btn-xs btn-danger"
              title="刪除此自訂牌組"
              onClick={() => onDeleteDeck(d.id)}
            >
              <Trash2 size={11} />
            </button>
          </span>
        ))}
      </div>

      <div className="catalog-layout">
        {/* Left: Card Browser */}
        <div>
          <div className="filter-bar">
            <input
              className="input"
              placeholder="搜尋卡名、卡號、系統、關鍵字..."
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setLimit(48);
              }}
            />
            <select
              className="select"
              value={setFilter}
              onChange={(e) => {
                setSetFilter(e.target.value);
                setLimit(48);
              }}
            >
              <option value="ALL">全部彈數</option>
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
              檢索結果：{filtered.length}
            </div>
          </div>

          <div className="card-grid">
            {filtered.slice(0, limit).map((card) => {
              const cnt = countOf(card.id);
              return (
                <div
                  key={card.id}
                  className="catalog-card"
                  onMouseEnter={() => setInspected(card)}
                  onClick={() => adjustCard(card.id, 1)}
                >
                  <img
                    src={card.image}
                    alt={card.name}
                    loading="lazy"
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).src = assetUrl('/cards/back.webp');
                    }}
                  />
                  {cnt > 0 && (
                    <span
                      className="hand-cost-pill"
                      style={{ left: 'auto', right: 4, background: 'var(--gold)', color: '#111' }}
                    >
                      ×{cnt}
                    </span>
                  )}
                  <div className="catalog-card-meta">
                    <div className="catalog-card-name" title={card.name}>
                      {card.name}
                    </div>
                    <div className="catalog-card-sub">
                      <span>{card.id}</span>
                      <span>費 {card.cost}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {filtered.length > limit && (
            <div style={{ textAlign: 'center', marginTop: 18 }}>
              <button type="button" className="btn" onClick={() => setLimit((n) => n + 48)}>
                載入更多（已顯示 {limit} / {filtered.length}）
              </button>
            </div>
          )}
        </div>

        {/* Right: Current Deck Panel + Inspector */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16, position: 'sticky', top: 76 }}>
          <div className="panel" style={{ padding: 16 }}>
            <div className="form-field" style={{ marginBottom: 10 }}>
              <label>牌組名稱</label>
              <input
                className="input"
                value={deckName}
                onChange={(e) => setDeckName(e.target.value)}
                maxLength={28}
              />
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 10,
                fontSize: 13,
                fontWeight: 700,
              }}
            >
              <span>總張數：{validation.totalCards} 張</span>
              {validation.valid ? (
                <span style={{ color: 'var(--success)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <CheckCircle2 size={14} /> 符合官方規範
                </span>
              ) : (
                <span style={{ color: 'var(--danger)' }}>{validation.errors[0]}</span>
              )}
            </div>

            {/* Type counts */}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
              <span className="tag">靈魂 {costCurve.cats.spirit}</span>
              <span className="tag tag-gold">合體 {costCurve.cats.brave}</span>
              <span className="tag">核心 {costCurve.cats.nexus}</span>
              <span className="tag">魔法 {costCurve.cats.magic}</span>
            </div>

            {/* Cost Curve Bars */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(6, 1fr)',
                gap: 6,
                alignItems: 'end',
                height: 54,
                padding: '6px 8px',
                borderRadius: 6,
                background: '#0c121e',
                marginBottom: 12,
              }}
            >
              {['≤2', '3', '4', '5', '6', '7+'].map((lbl, i) => (
                <div key={lbl} style={{ textAlign: 'center' }}>
                  <div
                    style={{
                      height: `${Math.max(4, Math.round((costCurve.buckets[i] / costCurve.max) * 28))}px`,
                      background: 'var(--gold)',
                      borderRadius: 3,
                      marginBottom: 2,
                    }}
                    title={`費用 ${lbl}: ${costCurve.buckets[i]} 張`}
                  />
                  <div style={{ fontSize: 10, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                    {lbl}
                  </div>
                </div>
              ))}
            </div>

            {/* Deck Card Rows */}
            <div style={{ maxHeight: 260, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 5 }}>
              {entries
                .slice()
                .sort((a, b) => (catalog[a.cardId]?.cost ?? 0) - (catalog[b.cardId]?.cost ?? 0))
                .map((e) => {
                  const c = catalog[e.cardId];
                  if (!c) return null;
                  return (
                    <div
                      key={e.cardId}
                      onMouseEnter={() => setInspected(c)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '5px 8px',
                        borderRadius: 6,
                        background: 'var(--bg-table)',
                        border: '1px solid var(--border-muted)',
                        fontSize: 12,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                        <span className={`attr-dot sm attr-${c.colors[0]}`}>{c.cost}</span>
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            fontWeight: 600,
                          }}
                        >
                          {c.name}
                        </span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={() => adjustCard(e.cardId, -1)}
                        >
                          -
                        </button>
                        <span style={{ width: 18, textAlign: 'center', fontFamily: 'var(--font-mono)', fontWeight: 700 }}>
                          {e.count}
                        </span>
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={() => adjustCard(e.cardId, 1)}
                        >
                          +
                        </button>
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>

          <div className="panel" style={{ padding: 0 }}>
            <CardInspector card={inspected} />
          </div>
        </div>
      </div>
    </div>
  );
};
