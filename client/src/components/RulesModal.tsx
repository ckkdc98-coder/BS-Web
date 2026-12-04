import React from 'react';
import { BookOpen, X } from 'lucide-react';

interface RulesData {
  version?: string;
  source?: string;
  scope?: string;
  victoryConditions?: string[];
  deckRules?: string[];
  gameSetup?: string[];
  turnPhases?: { id: string; name: string; desc: string }[];
  braveRules?: string[];
  keywords?: { name: string; color: string; desc: string }[];
}

interface RulesModalProps {
  rules: RulesData;
  onClose: () => void;
}

export const RulesModal: React.FC<RulesModalProps> = ({ rules, onClose }) => {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <h2 className="panel-title">
            <BookOpen size={18} color="var(--gold-bright)" />
            官方規則手冊摘要（{rules.version ?? 'ETERNAL VER.17.0'}）
          </h2>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            <X size={15} /> 關閉
          </button>
        </div>

        <p style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 0 }}>
          依據專案內官方規則手冊 <code>{rules.source ?? 'official-rule-manual_eternal.pdf'}</code> 實作。
          目前收錄範圍：<strong>{rules.scope}</strong>
        </p>

        <section style={{ marginBottom: 18 }}>
          <h3 style={{ fontSize: 14, color: 'var(--gold-bright)', marginBottom: 8 }}>勝利條件與牌組規定</h3>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: 'var(--text-secondary)' }}>
            {(rules.victoryConditions ?? []).map((item, i) => (
              <li key={i} style={{ marginBottom: 4 }}>{item}</li>
            ))}
            {(rules.deckRules ?? []).map((item, i) => (
              <li key={`d${i}`} style={{ marginBottom: 4 }}>{item}</li>
            ))}
          </ul>
        </section>

        <section style={{ marginBottom: 18 }}>
          <h3 style={{ fontSize: 14, color: 'var(--gold-bright)', marginBottom: 8 }}>回合 7 階段流程</h3>
          <div style={{ display: 'grid', gap: 8 }}>
            {(rules.turnPhases ?? []).map((p) => (
              <div
                key={p.id}
                style={{
                  padding: '9px 12px',
                  borderRadius: 8,
                  background: 'var(--bg-table)',
                  border: '1px solid var(--border-muted)',
                  fontSize: 13,
                }}
              >
                <strong style={{ color: 'var(--text-primary)' }}>{p.name}</strong>
                <div style={{ color: 'var(--text-secondary)', marginTop: 2 }}>{p.desc}</div>
              </div>
            ))}
          </div>
        </section>

        <section style={{ marginBottom: 18 }}>
          <h3 style={{ fontSize: 14, color: 'var(--gold-bright)', marginBottom: 8 }}>合體卡（Brave）官方規則</h3>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: 'var(--text-secondary)' }}>
            {(rules.braveRules ?? []).map((item, i) => (
              <li key={i} style={{ marginBottom: 5 }}>{item}</li>
            ))}
          </ul>
        </section>

        <section>
          <h3 style={{ fontSize: 14, color: 'var(--gold-bright)', marginBottom: 8 }}>十二星座篇主要關鍵字百科</h3>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 8 }}>
            {(rules.keywords ?? []).map((kw) => (
              <div
                key={kw.name}
                style={{
                  padding: '9px 11px',
                  borderRadius: 8,
                  background: 'var(--bg-table)',
                  border: '1px solid var(--border-muted)',
                  fontSize: 12,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                  <span className={`attr-dot sm attr-${kw.color}`} />
                  <strong>{kw.name}</strong>
                </div>
                <div style={{ color: 'var(--text-secondary)' }}>{kw.desc}</div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
};
