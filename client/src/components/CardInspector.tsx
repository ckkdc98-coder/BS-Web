import React, { useState } from 'react';
import {
  CATEGORY_LABELS_ZH,
  COLOR_LABELS_ZH,
  type CardColor,
  type CardData,
} from '@bs-web/shared';
import { ExternalLink, Languages } from 'lucide-react';
import { assetUrl } from '../utils/assetUrl';

interface CardInspectorProps {
  card: CardData | null;
  extraHeader?: React.ReactNode;
}

export const CardInspector: React.FC<CardInspectorProps> = ({ card, extraHeader }) => {
  const [showJa, setShowJa] = useState(false);

  if (!card) {
    return (
      <div className="inspector-box" style={{ color: 'var(--text-muted)', fontSize: 13 }}>
        點擊或游標懸停在任意卡牌上，即可檢視高清官方卡圖與完整繁體中文規則效果。
      </div>
    );
  }

  return (
    <div className="inspector-box">
      <div className="inspector-top">
        <img
          src={card.image}
          alt={card.name}
          className="inspector-img"
          onError={(e) => {
            (e.currentTarget as HTMLImageElement).src = assetUrl('/cards/back.webp');
          }}
        />
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4, flexWrap: 'wrap' }}>
            <span className="tag tag-gold">{card.id}</span>
            <span className="tag">{card.rarity}</span>
            <span className="tag">{CATEGORY_LABELS_ZH[card.category]}</span>
          </div>
          <div style={{ fontWeight: 800, fontSize: 15, lineHeight: 1.3 }}>{card.name}</div>
          {card.nameJa !== card.name && (
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>{card.nameJa}</div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
            {card.colors.map((c) => (
              <span key={c} className={`attr-dot sm attr-${c}`} title={COLOR_LABELS_ZH[c]}>
                {COLOR_LABELS_ZH[c]}
              </span>
            ))}
            <span style={{ fontSize: 12, fontWeight: 700, fontFamily: 'var(--font-mono)' }}>
              費用 {card.cost}
            </span>
            {card.reductions.length > 0 && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>減輕</span>
                {card.reductions.map((r, idx) => (
                  <span key={idx} className={`attr-dot sm attr-${r}`}>
                    {r === 'any' ? '全' : COLOR_LABELS_ZH[r as CardColor]}
                  </span>
                ))}
              </span>
            )}
          </div>

          <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 6 }}>
            {card.systems.length > 0 && <span>系統：{card.systems.join('・')}　</span>}
            {card.symbols > 0 && <span>標誌：{'◆'.repeat(card.symbols)}</span>}
          </div>

          {card.levels.length > 0 && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
              {card.levels.map((lv) => (
                <span key={lv.lv} className="tag" style={{ fontFamily: 'var(--font-mono)' }}>
                  Lv{lv.lv}({lv.core}){lv.bp !== null ? ` ${lv.bp}` : ''}
                </span>
              ))}
              {card.braveBp !== null && (
                <span className="tag tag-gold" style={{ fontFamily: 'var(--font-mono)' }}>
                  合體+{card.braveBp}
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      {extraHeader}

      {card.keywords.length > 0 && (
        <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginBottom: 8 }}>
          {card.keywords.map((kw) => (
            <span key={kw} className="tag tag-kw">
              【{kw}】
            </span>
          ))}
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
        <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)' }}>
          {showJa ? '官方日文原文效果' : '繁體中文效果說明'}
        </span>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className="btn btn-xs"
            onClick={() => setShowJa((v) => !v)}
          >
            <Languages size={12} /> {showJa ? '切換繁中' : '日文原文'}
          </button>
          <a
            href={card.officialUrl}
            target="_blank"
            rel="noreferrer"
            className="btn btn-xs"
            style={{ textDecoration: 'none' }}
          >
            <ExternalLink size={12} /> 官網
          </a>
        </div>
      </div>

      <div className="inspector-effects">
        {(showJa ? card.effectsJa : card.effects).length === 0 ? (
          <div className="inspector-effect-line" style={{ color: 'var(--text-muted)' }}>
            （無特殊效果）
          </div>
        ) : (
          (showJa ? card.effectsJa : card.effects).map((line, i) => (
            <div key={i} className="inspector-effect-line">
              {line}
            </div>
          ))
        )}
      </div>
    </div>
  );
};
