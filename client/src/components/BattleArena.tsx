import React, { useMemo, useState } from 'react';
import {
  calculateActualCost,
  calculateReductionDetail,
  canBraveCombine,
  COLOR_LABELS_ZH,
  getAwakenType,
  getFieldSymbols,
  getMagicTimings,
  getNexusLevel,
  getUnitBP,
  getUnitKeywords,
  getUnitLevel,
  getUnitSymbols,
  isSwiftCard,
  PHASE_LABELS_ZH,
  type CardCatalog,
  type CardColor,
  type CardData,
  type FieldUnit,
  type GameAction,
  type MaskedPlayerState,
  type PlayerIndex,
  type PublicGameState,
  type TurnPhase,
} from '@bs-web/shared';
import {
  BookOpen,
  Flag,
  LogOut,
  MessageSquare,
  Send,
  Shield,
  Sparkles,
  Swords,
  Wrench,
} from 'lucide-react';
import { CardInspector } from './CardInspector';
import { assetUrl } from '../utils/assetUrl';

interface ChatMessage {
  sender: string;
  message: string;
  timestamp: number;
}

interface BattleArenaProps {
  state: PublicGameState;
  catalog: CardCatalog;
  roomCode: string;
  chatMessages: ChatMessage[];
  onAction: (action: GameAction) => void;
  onSendChat: (msg: string) => void;
  onLeaveRoom: () => void;
  onOpenRules: () => void;
}

const PHASE_ORDER: TurnPhase[] = [
  'start',
  'core',
  'draw',
  'refresh',
  'main',
  'attack',
  'end',
];

export const BattleArena: React.FC<BattleArenaProps> = ({
  state,
  catalog,
  roomCode,
  chatMessages,
  onAction,
  onSendChat,
  onLeaveRoom,
  onOpenRules,
}) => {
  const viewerIdx: PlayerIndex = state.viewerIndex === 1 ? 1 : 0;
  const isSpectator = state.viewerIndex === 'spectator';
  const oppIdx: PlayerIndex = viewerIdx === 0 ? 1 : 0;

  const me = state.players[viewerIdx];
  const opp = state.players[oppIdx];

  const isMyTurn = !isSpectator && state.activePlayer === viewerIdx;
  const isMyFlash =
    !isSpectator &&
    state.phase === 'attack' &&
    (state.battle.subStep === 'flash1' || state.battle.subStep === 'flash2') &&
    state.battle.flashTurn === viewerIdx;
  const isMyBlock =
    !isSpectator &&
    state.phase === 'attack' &&
    state.battle.subStep === 'block' &&
    state.activePlayer !== viewerIdx;

  const [inspectedCard, setInspectedCard] = useState<CardData | null>(null);
  const [selectedHandUid, setSelectedHandUid] = useState<string | null>(null);
  const [selectedUnit, setSelectedUnit] = useState<{ owner: PlayerIndex; uid: string } | null>(
    null
  );
  const [useSoulCore, setUseSoulCore] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<'log' | 'manual' | 'chat'>('log');
  const [chatInput, setChatInput] = useState('');
  const [manualTargetPlayer, setManualTargetPlayer] = useState<PlayerIndex>(viewerIdx);

  const selectedHandInst = useMemo(
    () => me.hand.find((h) => h.uid === selectedHandUid) ?? null,
    [me.hand, selectedHandUid]
  );
  const selectedHandCard = selectedHandInst ? catalog[selectedHandInst.cardId] ?? null : null;

  const selectedFieldUnit: FieldUnit | null = useMemo(() => {
    if (!selectedUnit) return null;
    return (
      state.players[selectedUnit.owner].field.find((u) => u.uid === selectedUnit.uid) ?? null
    );
  }, [selectedUnit, state.players]);

  const bpContext = useMemo(
    () => ({ activePlayer: state.activePlayer, phase: state.phase }),
    [state.activePlayer, state.phase]
  );

  const unitBpOf = (unit: FieldUnit, owner: PlayerIndex) =>
    getUnitBP(unit, catalog, state.players[owner], bpContext);

  const myFieldSymbols = useMemo(() => getFieldSymbols(me, catalog), [me, catalog]);
  const myActiveSymbolEntries = useMemo(
    () =>
      (['red', 'purple', 'green', 'white', 'yellow', 'blue'] as CardColor[])
        .map((c) => [c, myFieldSymbols[c]] as const)
        .filter(([, n]) => n > 0),
    [myFieldSymbols]
  );

  // Helper: exact bipartite cost reduction
  const actualCostOf = (card: CardData, p: MaskedPlayerState) =>
    calculateActualCost(card, p, catalog);

  const selectedHandReduction = useMemo(
    () => (selectedHandCard ? calculateReductionDetail(selectedHandCard, me, catalog) : null),
    [selectedHandCard, me, catalog]
  );

  // Determine prompt text for the central Battle Banner
  const bannerPrompt = useMemo(() => {
    if (state.winner !== null) {
      return `對戰結束！勝者：${state.players[state.winner].name}（${state.winReason ?? ''}）`;
    }
    if (state.phase === 'mulligan') {
      return me.mulliganDone
        ? '您已完成起始調度，正等待對手決定...'
        : '起始調度階段：請決定保留起始 4 張手牌，或洗回重抽 1 次！';
    }
    if (state.phase === 'main') {
      return isMyTurn
        ? '主要階段：點擊手牌召喚／合體／配置，或點擊場地靈魂調整能量；完成後進入攻擊階段。'
        : `對手（${state.players[state.activePlayer].name}）的主要階段...`;
    }
    if (state.phase === 'attack') {
      if (state.battle.subStep === 'idle') {
        return isMyTurn
          ? '攻擊階段：點擊我方「回復狀態」的靈魂卡宣告攻擊，或結束回合。'
          : `對手（${state.players[state.activePlayer].name}）正在選擇攻擊靈魂卡...`;
      }
      if (state.battle.subStep === 'flash1' || state.battle.subStep === 'flash2') {
        const num = state.battle.subStep === 'flash1' ? '第 1 次' : '第 2 次';
        return isMyFlash
          ? `靈動時機（${num}・輪到您）：可使用靈動魔法、【神速】或【覺醒／超覺醒】，或點擊跳過。`
          : `靈動時機（${num}）：等待對手決定是否發動靈動效果...`;
      }
      if (state.battle.subStep === 'block') {
        return isMyBlock
          ? `宣告阻擋：點擊我方回復狀態靈魂卡進行阻擋${state.battle.clashActive ? '（【激突】強制阻擋生效中！）' : '，或選擇不阻擋'}。`
          : '等待防禦方宣告阻擋...';
      }
      if (state.battle.subStep === 'brave_leave_choice') {
        return '合體靈魂離場判定：請選擇合體卡是否保留在場上！';
      }
    }
    return `${PHASE_LABELS_ZH[state.phase]}`;
  }, [state, me.mulliganDone, isMyTurn, isMyFlash, isMyBlock]);

  const handleFieldUnitClick = (owner: PlayerIndex, unit: FieldUnit) => {
    const card = catalog[unit.cardId];
    if (card) setInspectedCard(card);
    setSelectedUnit({ owner, uid: unit.uid });

    // 攻擊階段直接點我方回復靈魂宣告攻擊
    if (
      owner === viewerIdx &&
      isMyTurn &&
      state.phase === 'attack' &&
      state.battle.subStep === 'idle' &&
      !unit.exhausted
    ) {
      onAction({ type: 'DECLARE_ATTACK', attackerUid: unit.uid });
      return;
    }

    // 宣告阻擋階段直接點我方回復靈魂宣告阻擋
    if (owner === viewerIdx && isMyBlock && !unit.exhausted) {
      onAction({ type: 'DECLARE_BLOCK', blockerUid: unit.uid });
      return;
    }
  };

  const renderUnitCard = (unit: FieldUnit, owner: PlayerIndex) => {
    const card = catalog[unit.cardId];
    if (!card) return null;
    const lv = getUnitLevel(unit, catalog);
    const bp = unitBpOf(unit, owner);
    const baseRowBp = card.levels.find((l) => l.lv === lv)?.bp ?? 0;
    const braveBp = unit.brave ? catalog[unit.brave.cardId]?.braveBp ?? 0 : 0;
    const isBoosted = bp > baseRowBp + braveBp;
    const syms = getUnitSymbols(unit, catalog);
    const braveCard = unit.brave ? catalog[unit.brave.cardId] : null;
    const isAttacker = state.battle.attackerUid === unit.uid;
    const isBlocker = state.battle.blockerUid === unit.uid;
    const isSel = selectedUnit?.owner === owner && selectedUnit?.uid === unit.uid;

    return (
      <div
        key={unit.uid}
        className={`field-unit-card ${unit.exhausted ? 'exhausted' : ''} ${
          isAttacker ? 'attacking' : ''
        } ${isBlocker ? 'blocking' : ''} ${isSel ? 'selected' : ''}`}
        onMouseEnter={() => setInspectedCard(card)}
        onClick={() => handleFieldUnitClick(owner, unit)}
        title={`${card.name}｜Lv${lv} BP ${bp}｜能量 ${unit.cores}`}
      >
        <img
          src={card.image}
          alt={card.name}
          className="field-unit-img"
          onError={(e) => {
            (e.currentTarget as HTMLImageElement).src = assetUrl('/cards/back.webp');
          }}
        />
        <div className="unit-overlay-top">
          <span className="unit-badge">Lv{lv}</span>
          <span className="unit-badge" style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
            <span className={`core-gem ${unit.hasSoulCore ? 'soul' : ''}`} style={{ width: 9, height: 9 }} />
            {unit.cores}
          </span>
        </div>
        {braveCard && (
          <div
            className="brave-underlay"
            title={`合體：${braveCard.name} (+${braveCard.braveBp ?? 0})`}
            onClick={(e) => {
              e.stopPropagation();
              setInspectedCard(braveCard);
            }}
          >
            合體+{braveCard.braveBp ?? 0}
          </div>
        )}
        <div className="unit-bp-bar">
          <span style={{ color: isBoosted ? '#7ef0b3' : '#fff' }}>
            {bp}
          </span>
          <span style={{ color: 'var(--gold-bright)', fontSize: 10 }}>
            {'◆'.repeat(Math.min(3, syms))}
          </span>
        </div>
      </div>
    );
  };

  // Eligible Brave targets on my field when a Brave hand card is selected
  const braveTargetsForHand = useMemo(() => {
    if (!selectedHandCard || selectedHandCard.category !== 'brave') return [];
    return me.field.filter((u) => canBraveCombine(selectedHandCard, u, catalog).ok);
  }, [selectedHandCard, me.field, catalog]);

  // Eligible Awaken sources when my selected unit has Awaken / Super Awaken in Flash (includes Nexus-granted Awaken!)
  const awakenType =
    selectedFieldUnit && selectedUnit?.owner === viewerIdx
      ? getAwakenType(selectedFieldUnit, catalog, me)
      : null;

  const myBraveOnFieldTargets = useMemo(() => {
    if (!selectedFieldUnit || selectedUnit?.owner !== viewerIdx) return [];
    const card = catalog[selectedFieldUnit.cardId];
    if (!card || card.category !== 'brave') return [];
    return me.field.filter(
      (u) => u.uid !== selectedFieldUnit.uid && canBraveCombine(card, u, catalog).ok
    );
  }, [selectedFieldUnit, selectedUnit, viewerIdx, me.field, catalog]);

  const mySwapTargets = useMemo(() => {
    if (!selectedFieldUnit || selectedUnit?.owner !== viewerIdx || !selectedFieldUnit.brave)
      return [];
    const bCard = catalog[selectedFieldUnit.brave.cardId];
    if (!bCard) return [];
    return me.field.filter(
      (u) =>
        u.uid !== selectedFieldUnit.uid &&
        !u.brave &&
        canBraveCombine(bCard, u, catalog).ok
    );
  }, [selectedFieldUnit, selectedUnit, viewerIdx, me.field, catalog]);

  return (
    <div className="arena-layout">
      {/* Main Playmat */}
      <div className="arena-board">
        {/* Top Phase Rail */}
        <div className="phase-rail">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="tag tag-gold" style={{ fontFamily: 'var(--font-mono)' }}>
              房號 {roomCode}
            </span>
            <span style={{ fontSize: 13, fontWeight: 800 }}>
              第 {state.turnNumber} 回合・{state.players[state.activePlayer].name}
            </span>
          </div>
          <div className="phase-steps">
            {PHASE_ORDER.map((ph) => (
              <span
                key={ph}
                className={`phase-step ${state.phase === ph ? 'active' : ''}`}
              >
                {PHASE_LABELS_ZH[ph].replace('階段', '')}
              </span>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="btn btn-xs" onClick={onOpenRules}>
              <BookOpen size={12} /> 規則
            </button>
            {!isSpectator && state.winner === null && (
              <button
                type="button"
                className="btn btn-xs btn-danger"
                onClick={() => {
                  if (window.confirm('確定要投降嗎？')) onAction({ type: 'SURRENDER' });
                }}
              >
                <Flag size={12} /> 投降
              </button>
            )}
            <button type="button" className="btn btn-xs" onClick={onLeaveRoom}>
              <LogOut size={12} /> 離開
            </button>
          </div>
        </div>

        {/* Opponent HUD */}
        <div className={`player-hud ${state.activePlayer === oppIdx ? 'active-turn' : ''}`}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <strong style={{ fontSize: 14 }}>{opp.name}</strong>
            {state.activePlayer === oppIdx && <span className="tag tag-gold">行動回合</span>}
          </div>
          <div className="hud-stats">
            <span className="stat-chip" title="對手生命值">
              <span className="core-gem life" /> 生命 {opp.life}
            </span>
            <span className="stat-chip" title="對手預備區能量">
              <span className={`core-gem ${opp.reserveHasSoulCore ? 'soul' : ''}`} /> 預備 {opp.reserve}
            </span>
            <span className="stat-chip" title="對手廢棄區能量">
              廢能量 {opp.trashCores}
            </span>
            <span className="stat-chip">手牌 {opp.handCount}</span>
            <span className="stat-chip">牌組 {opp.deckCount}</span>
            <span className="stat-chip">廢棄區 {opp.trash.length}</span>
          </div>
        </div>

        {/* Opponent Field */}
        <div className="field-zone">
          {opp.nexuses.length > 0 && (
            <div className="nexus-strip">
              {opp.nexuses.map((n) => {
                const c = catalog[n.cardId];
                if (!c) return null;
                return (
                  <div
                    key={n.uid}
                    className={`nexus-tile ${n.exhausted ? 'exhausted' : ''}`}
                    onMouseEnter={() => setInspectedCard(c)}
                    onClick={() => setInspectedCard(c)}
                  >
                    <img src={c.image} alt={c.name} />
                    <div>
                      <div style={{ fontWeight: 700 }}>{c.name}</div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        核心 Lv{getNexusLevel(n, catalog)}・能量 {n.cores}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <div className="field-row">
            {opp.field.length === 0 ? (
              <div style={{ color: 'var(--text-muted)', fontSize: 12, margin: 'auto' }}>
                對手場地目前無靈魂卡
              </div>
            ) : (
              opp.field.map((u) => renderUnitCard(u, oppIdx))
            )}
          </div>
        </div>

        {/* Central Tactical Battle Banner */}
        <div className="battle-banner">
          <div className="battle-prompt">{bannerPrompt}</div>
          <div className="battle-actions">
            {isMyTurn && state.phase === 'main' && (
              <button
                id="btn-next-phase"
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  setSelectedHandUid(null);
                  onAction({ type: 'NEXT_PHASE' });
                }}
              >
                <Swords size={14} />
                {state.turnNumber === 1 ? '結束第 1 回合' : '進入攻擊階段'}
              </button>
            )}

            {isMyTurn && state.phase === 'attack' && state.battle.subStep === 'idle' && (
              <button
                id="btn-end-attack"
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => onAction({ type: 'END_ATTACK_STEP' })}
              >
                結束攻擊階段／回合
              </button>
            )}

            {isMyFlash && (
              <button
                id="btn-flash-pass"
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => onAction({ type: 'FLASH_PASS' })}
              >
                跳過靈動時機
              </button>
            )}

            {isMyBlock && (
              <button
                id="btn-no-block"
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => onAction({ type: 'DECLARE_BLOCK', blockerUid: null })}
              >
                <Shield size={14} /> 不阻擋（承受生命傷害）
              </button>
            )}
          </div>
        </div>

        {/* Selected Field Unit Contextual Actions Bar */}
        {!isSpectator && selectedFieldUnit && selectedUnit?.owner === viewerIdx && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              padding: '7px 12px',
              borderRadius: 8,
              background: 'rgba(24, 35, 55, 0.92)',
              border: '1px solid var(--border-strong)',
              flexWrap: 'wrap',
              fontSize: 12,
            }}
          >
            <div>
              <strong>{catalog[selectedFieldUnit.cardId]?.name}</strong>
              <span style={{ color: 'var(--text-secondary)', marginLeft: 8 }}>
                Lv{getUnitLevel(selectedFieldUnit, catalog)}｜BP{' '}
                {unitBpOf(selectedFieldUnit, viewerIdx)}｜能量 {selectedFieldUnit.cores}
                {selectedFieldUnit.hasSoulCore ? '（含靈魂能量）' : ''}
              </span>
              {getUnitKeywords(selectedFieldUnit, catalog, me).length > 0 && (
                <span style={{ marginLeft: 8, color: '#8ccaff' }}>
                  {getUnitKeywords(selectedFieldUnit, catalog, me)
                    .map((k) => `【${k}】`)
                    .join('')}
                </span>
              )}
            </div>

            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {isMyTurn && state.phase === 'main' && (
                <>
                  <button
                    type="button"
                    className="btn btn-xs"
                    disabled={me.reserve < 1}
                    onClick={() =>
                      onAction({
                        type: 'MOVE_CORE',
                        from: { zone: 'reserve' },
                        to: { zone: 'unit', uid: selectedFieldUnit.uid },
                        amount: 1,
                        moveSoulCore: useSoulCore,
                      })
                    }
                  >
                    +1 能量（自預備區）
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs"
                    disabled={selectedFieldUnit.cores < 1}
                    onClick={() =>
                      onAction({
                        type: 'MOVE_CORE',
                        from: { zone: 'unit', uid: selectedFieldUnit.uid },
                        to: { zone: 'reserve' },
                        amount: 1,
                        moveSoulCore: useSoulCore,
                      })
                    }
                  >
                    -1 能量（回預備區）
                  </button>
                  {myBraveOnFieldTargets.map((t) => (
                    <button
                      key={t.uid}
                      type="button"
                      className="btn btn-xs btn-primary"
                      onClick={() =>
                        onAction({
                          type: 'BRAVE_ATTACH',
                          braveUnitUid: selectedFieldUnit.uid,
                          targetUnitUid: t.uid,
                        })
                      }
                    >
                      合體至「{catalog[t.cardId]?.name}」
                    </button>
                  ))}
                  {selectedFieldUnit.brave && (
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() =>
                        onAction({
                          type: 'BRAVE_SEPARATE',
                          unitUid: selectedFieldUnit.uid,
                          coresForBrave:
                            catalog[selectedFieldUnit.brave!.cardId]?.levels[0]?.core ?? 1,
                        })
                      }
                    >
                      分離合體卡
                    </button>
                  )}
                  {mySwapTargets.map((t) => (
                    <button
                      key={t.uid}
                      type="button"
                      className="btn btn-xs"
                      onClick={() =>
                        onAction({
                          type: 'BRAVE_SWAP',
                          sourceUnitUid: selectedFieldUnit.uid,
                          targetUnitUid: t.uid,
                        })
                      }
                    >
                      交換合體→{catalog[t.cardId]?.name}
                    </button>
                  ))}
                </>
              )}

              {isMyFlash && awakenType && (
                <>
                  {me.field
                    .filter((u) => u.uid !== selectedFieldUnit.uid && u.cores > 0)
                    .map((src) => (
                      <button
                        key={src.uid}
                        type="button"
                        className="btn btn-xs btn-primary"
                        onClick={() =>
                          onAction({
                            type: 'FLASH_AWAKEN',
                            targetUnitUid: selectedFieldUnit.uid,
                            sourceUnitUid: src.uid,
                            amount: 1,
                          })
                        }
                      >
                        <Sparkles size={11} /> 【{awakenType === 'super' ? '超覺醒' : '覺醒'}】從「
                        {catalog[src.cardId]?.name}」移 1 能量
                      </button>
                    ))}
                </>
              )}
            </div>
          </div>
        )}

        {/* My Field */}
        <div className="field-zone">
          <div className="field-row">
            {me.field.length === 0 ? (
              <div style={{ color: 'var(--text-muted)', fontSize: 12, margin: 'auto' }}>
                我方場地目前無靈魂卡（點擊下方手牌即可召喚！）
              </div>
            ) : (
              me.field.map((u) => renderUnitCard(u, viewerIdx))
            )}
          </div>
          {me.nexuses.length > 0 && (
            <div className="nexus-strip">
              {me.nexuses.map((n) => {
                const c = catalog[n.cardId];
                if (!c) return null;
                return (
                  <div
                    key={n.uid}
                    className={`nexus-tile ${n.exhausted ? 'exhausted' : ''}`}
                    onMouseEnter={() => setInspectedCard(c)}
                    onClick={() => setInspectedCard(c)}
                  >
                    <img src={c.image} alt={c.name} />
                    <div>
                      <div style={{ fontWeight: 700 }}>{c.name}</div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        核心 Lv{getNexusLevel(n, catalog)}・能量 {n.cores}
                      </div>
                    </div>
                    {isMyTurn && state.phase === 'main' && (
                      <div style={{ display: 'flex', gap: 3 }}>
                        <button
                          type="button"
                          className="btn btn-xs"
                          disabled={me.reserve < 1}
                          onClick={(e) => {
                            e.stopPropagation();
                            onAction({
                              type: 'MOVE_CORE',
                              from: { zone: 'reserve' },
                              to: { zone: 'nexus', uid: n.uid },
                              amount: 1,
                            });
                          }}
                        >
                          +
                        </button>
                        <button
                          type="button"
                          className="btn btn-xs"
                          disabled={n.cores < 1}
                          onClick={(e) => {
                            e.stopPropagation();
                            onAction({
                              type: 'MOVE_CORE',
                              from: { zone: 'nexus', uid: n.uid },
                              to: { zone: 'reserve' },
                              amount: 1,
                            });
                          }}
                        >
                          -
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* My HUD */}
        <div className={`player-hud ${state.activePlayer === viewerIdx ? 'active-turn' : ''}`}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <strong style={{ fontSize: 14 }}>{me.name}</strong>
            {state.activePlayer === viewerIdx && <span className="tag tag-gold">我的回合</span>}
            {!isSpectator && (
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={useSoulCore}
                  onChange={(e) => setUseSoulCore(e.target.checked)}
                />
                優先使用<span className="core-gem soul" style={{ width: 10, height: 10 }} />靈魂能量
              </label>
            )}
          </div>
          <div className="hud-stats">
            <span className="stat-chip">
              <span className="core-gem life" /> 生命 {me.life}
            </span>
            <span className="stat-chip">
              <span className={`core-gem ${me.reserveHasSoulCore ? 'soul' : ''}`} /> 預備區 {me.reserve}
            </span>
            <span className="stat-chip">
              <span className={`core-gem ${me.trashHasSoulCore ? 'soul' : ''}`} style={{ opacity: 0.6 }} /> 廢能量 {me.trashCores}
            </span>
            {myActiveSymbolEntries.length > 0 && (
              <span className="stat-chip" title="目前場地可提供減輕之標誌總數">
                標誌
                {myActiveSymbolEntries.map(([col, cnt]) => (
                  <span
                    key={col}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 2, marginLeft: 2 }}
                  >
                    <span className={`attr-dot sm attr-${col}`}>{COLOR_LABELS_ZH[col]}</span>
                    <span>×{cnt}</span>
                  </span>
                ))}
              </span>
            )}
            <span className="stat-chip">牌組 {me.deckCount}</span>
            <span className="stat-chip">廢棄區 {me.trash.length}</span>
          </div>
        </div>

        {/* Selected Hand Card Action Bar */}
        {!isSpectator && selectedHandInst && selectedHandCard && selectedHandReduction && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '8px 12px',
              borderRadius: 8,
              background: '#192438',
              border: '1px solid var(--gold)',
              flexWrap: 'wrap',
              fontSize: 12,
            }}
          >
            <div>
              <strong>{selectedHandCard.name}</strong>
              <span style={{ color: 'var(--gold-bright)', marginLeft: 8, fontFamily: 'var(--font-mono)' }}>
                原費 {selectedHandReduction.baseCost} − 減輕 {selectedHandReduction.reducedBy} ＝ 實付{' '}
                {selectedHandReduction.actualCost}
              </span>
              {selectedFieldUnit && (
                <span style={{ color: 'var(--text-secondary)', marginLeft: 8 }}>
                  已選目標：{catalog[selectedFieldUnit.cardId]?.name}
                </span>
              )}
            </div>

            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {isMyTurn && state.phase === 'main' && selectedHandCard.category === 'spirit' && (
                <button
                  type="button"
                  className="btn btn-primary btn-xs"
                  onClick={() => {
                    onAction({
                      type: 'SUMMON_SPIRIT',
                      handUid: selectedHandInst.uid,
                      initialCores: selectedHandCard.levels[0]?.core ?? 1,
                      useSoulCore,
                    });
                    setSelectedHandUid(null);
                  }}
                >
                  召喚靈魂卡（放 {selectedHandCard.levels[0]?.core ?? 1} 能量）
                </button>
              )}

              {isMyTurn && state.phase === 'main' && selectedHandCard.category === 'brave' && (
                <>
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => {
                      onAction({
                        type: 'SUMMON_SPIRIT',
                        handUid: selectedHandInst.uid,
                        initialCores: selectedHandCard.levels[0]?.core ?? 1,
                        useSoulCore,
                      });
                      setSelectedHandUid(null);
                    }}
                  >
                    靈魂狀態召喚
                  </button>
                  {braveTargetsForHand.map((t) => (
                    <button
                      key={t.uid}
                      type="button"
                      className="btn btn-primary btn-xs"
                      onClick={() => {
                        onAction({
                          type: 'SUMMON_SPIRIT',
                          handUid: selectedHandInst.uid,
                          initialCores: 0,
                          targetUnitUid: t.uid,
                        });
                        setSelectedHandUid(null);
                      }}
                    >
                      直接合體至「{catalog[t.cardId]?.name}」
                    </button>
                  ))}
                </>
              )}

              {isMyTurn && state.phase === 'main' && selectedHandCard.category === 'nexus' && (
                <button
                  type="button"
                  className="btn btn-primary btn-xs"
                  onClick={() => {
                    onAction({
                      type: 'DEPLOY_NEXUS',
                      handUid: selectedHandInst.uid,
                      initialCores: 0,
                    });
                    setSelectedHandUid(null);
                  }}
                >
                  配置核心卡
                </button>
              )}

              {isMyTurn &&
                state.phase === 'main' &&
                selectedHandCard.category === 'magic' && (
                  <button
                    type="button"
                    className="btn btn-primary btn-xs"
                    onClick={() => {
                      const timings = getMagicTimings(selectedHandCard);
                      onAction({
                        type: 'PLAY_MAGIC',
                        handUid: selectedHandInst.uid,
                        timing: timings.hasMain ? 'main' : 'flash',
                        targetUid: selectedUnit?.uid,
                        targetOwner: selectedUnit?.owner,
                      });
                      setSelectedHandUid(null);
                    }}
                  >
                    發動魔法卡
                  </button>
                )}

              {isMyFlash &&
                selectedHandCard.category === 'magic' &&
                getMagicTimings(selectedHandCard).hasFlash && (
                  <button
                    type="button"
                    className="btn btn-primary btn-xs"
                    onClick={() => {
                      onAction({
                        type: 'PLAY_MAGIC',
                        handUid: selectedHandInst.uid,
                        timing: 'flash',
                        targetUid: selectedUnit?.uid,
                        targetOwner: selectedUnit?.owner,
                      });
                      setSelectedHandUid(null);
                    }}
                  >
                    發動【靈動】魔法
                  </button>
                )}

              {isMyFlash && isSwiftCard(selectedHandCard) && (
                <button
                  type="button"
                  className="btn btn-primary btn-xs"
                  onClick={() => {
                    onAction({
                      type: 'FLASH_SWIFT_SUMMON',
                      handUid: selectedHandInst.uid,
                      initialCores: selectedHandCard.levels[0]?.core ?? 1,
                      useSoulCore,
                    });
                    setSelectedHandUid(null);
                  }}
                >
                  【神速】靈動召喚
                </button>
              )}

              <button
                type="button"
                className="btn btn-xs"
                onClick={() => setSelectedHandUid(null)}
              >
                取消選取
              </button>
            </div>
          </div>
        )}

        {/* My Hand Tray */}
        <div className="hand-tray">
          {isSpectator ? (
            <div style={{ color: 'var(--text-muted)', fontSize: 13, margin: 'auto' }}>
              觀戰模式（玩家手牌已隱藏）
            </div>
          ) : me.hand.length === 0 ? (
            <div style={{ color: 'var(--text-muted)', fontSize: 13, margin: 'auto' }}>
              目前沒有手牌
            </div>
          ) : (
            me.hand.map((inst) => {
              const card = catalog[inst.cardId];
              if (!card) return null;
              const reducedCost = actualCostOf(card, me);
              const isSel = selectedHandUid === inst.uid;
              return (
                <div
                  key={inst.uid}
                  className={`hand-card ${isSel ? 'selected' : ''}`}
                  onMouseEnter={() => setInspectedCard(card)}
                  onClick={() => {
                    setInspectedCard(card);
                    setSelectedHandUid(isSel ? null : inst.uid);
                  }}
                >
                  <img
                    src={card.image}
                    alt={card.name}
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).src = assetUrl('/cards/back.webp');
                    }}
                  />
                  <span
                    className="hand-cost-pill"
                    title={`原費用 ${card.cost}，減輕後 ${reducedCost}`}
                  >
                    {reducedCost < card.cost ? `${reducedCost}↓` : reducedCost}
                  </span>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Right Sidebar: Inspector + Log / Semi-Auto Manual Override / Chat */}
      <aside className="arena-sidebar">
        <CardInspector card={inspectedCard} />

        <div className="sidebar-tabs">
          <button
            type="button"
            className={`sidebar-tab ${sidebarTab === 'log' ? 'active' : ''}`}
            onClick={() => setSidebarTab('log')}
          >
            戰報 ({state.logs.length})
          </button>
          <button
            type="button"
            className={`sidebar-tab ${sidebarTab === 'manual' ? 'active' : ''}`}
            onClick={() => setSidebarTab('manual')}
          >
            <Wrench size={12} style={{ verticalAlign: -2 }} /> 手動微調
          </button>
          <button
            type="button"
            className={`sidebar-tab ${sidebarTab === 'chat' ? 'active' : ''}`}
            onClick={() => setSidebarTab('chat')}
          >
            <MessageSquare size={12} style={{ verticalAlign: -2 }} /> 聊天
          </button>
        </div>

        <div className="sidebar-body">
          {sidebarTab === 'log' && (
            <div>
              {state.logs
                .slice()
                .reverse()
                .map((log) => (
                  <div key={log.id} className={`log-item ${log.kind}`}>
                    <span style={{ color: 'var(--text-muted)', marginRight: 6, fontFamily: 'var(--font-mono)' }}>
                      T{log.turn}
                    </span>
                    {log.text}
                  </div>
                ))}
            </div>
          )}

          {sidebarTab === 'manual' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                半自動規則引擎輔助面板：遇到複雜特殊卡牌效果時，雙方可直接手動修正，所有操作皆會同步紀錄於戰報。
              </div>

              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className={`btn btn-xs ${manualTargetPlayer === viewerIdx ? 'btn-primary' : ''}`}
                  style={{ flex: 1 }}
                  onClick={() => setManualTargetPlayer(viewerIdx)}
                >
                  目標：我方
                </button>
                <button
                  type="button"
                  className={`btn btn-xs ${manualTargetPlayer === oppIdx ? 'btn-primary' : ''}`}
                  style={{ flex: 1 }}
                  onClick={() => setManualTargetPlayer(oppIdx)}
                >
                  目標：對手
                </button>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-xs"
                  disabled={isSpectator}
                  onClick={() =>
                    onAction({ type: 'MANUAL_ADJUST', op: 'draw', targetPlayer: manualTargetPlayer, amount: 1 })
                  }
                >
                  抽 1 張牌
                </button>
                <button
                  type="button"
                  className="btn btn-xs"
                  disabled={isSpectator}
                  onClick={() =>
                    onAction({ type: 'MANUAL_ADJUST', op: 'mill', targetPlayer: manualTargetPlayer, amount: 1 })
                  }
                >
                  破棄牌頂 1 張
                </button>
                <button
                  type="button"
                  className="btn btn-xs"
                  disabled={isSpectator}
                  onClick={() =>
                    onAction({ type: 'MANUAL_ADJUST', op: 'add_reserve_core', targetPlayer: manualTargetPlayer, amount: 1 })
                  }
                >
                  預備能量 +1
                </button>
                <button
                  type="button"
                  className="btn btn-xs"
                  disabled={isSpectator}
                  onClick={() =>
                    onAction({ type: 'MANUAL_ADJUST', op: 'sub_reserve_core', targetPlayer: manualTargetPlayer, amount: 1 })
                  }
                >
                  預備能量 -1
                </button>
                <button
                  type="button"
                  className="btn btn-xs"
                  disabled={isSpectator}
                  onClick={() =>
                    onAction({ type: 'MANUAL_ADJUST', op: 'add_life', targetPlayer: manualTargetPlayer, amount: 1 })
                  }
                >
                  生命值 +1
                </button>
                <button
                  type="button"
                  className="btn btn-xs"
                  disabled={isSpectator}
                  onClick={() =>
                    onAction({ type: 'MANUAL_ADJUST', op: 'sub_life', targetPlayer: manualTargetPlayer, amount: 1 })
                  }
                >
                  生命值 -1
                </button>
                <button
                  type="button"
                  className="btn btn-xs"
                  disabled={isSpectator}
                  onClick={() =>
                    onAction({ type: 'MANUAL_ADJUST', op: 'recover_trash', targetPlayer: manualTargetPlayer })
                  }
                >
                  廢棄區回收 1 張
                </button>
                <button
                  type="button"
                  className="btn btn-xs"
                  disabled={isSpectator || !selectedHandUid}
                  onClick={() => {
                    if (!selectedHandUid) return;
                    onAction({
                      type: 'MANUAL_ADJUST',
                      op: 'free_summon',
                      targetPlayer: viewerIdx,
                      targetUid: selectedHandUid,
                    });
                    setSelectedHandUid(null);
                  }}
                >
                  手牌免費登場
                </button>
              </div>

              {selectedFieldUnit && selectedUnit && (
                <div style={{ borderTop: '1px solid var(--border-muted)', paddingTop: 8 }}>
                  <div style={{ fontSize: 11, color: 'var(--gold)', marginBottom: 6 }}>
                    已選取場地卡牌：{catalog[selectedFieldUnit.cardId]?.name}
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-xs"
                      disabled={isSpectator}
                      onClick={() =>
                        onAction({
                          type: 'MANUAL_ADJUST',
                          op: 'toggle_exhaust',
                          targetPlayer: selectedUnit.owner,
                          targetUid: selectedUnit.uid,
                        })
                      }
                    >
                      切換疲勞／回復
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs"
                      disabled={isSpectator}
                      onClick={() =>
                        onAction({
                          type: 'MANUAL_ADJUST',
                          op: 'modify_bp',
                          targetPlayer: selectedUnit.owner,
                          targetUid: selectedUnit.uid,
                          amount: 3000,
                        })
                      }
                    >
                      BP +3000
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs"
                      disabled={isSpectator}
                      onClick={() =>
                        onAction({
                          type: 'MANUAL_ADJUST',
                          op: 'bounce_unit',
                          targetPlayer: selectedUnit.owner,
                          targetUid: selectedUnit.uid,
                        })
                      }
                    >
                      返回手牌
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs btn-danger"
                      disabled={isSpectator}
                      onClick={() =>
                        onAction({
                          type: 'MANUAL_ADJUST',
                          op: 'destroy_unit',
                          targetPlayer: selectedUnit.owner,
                          targetUid: selectedUnit.uid,
                        })
                      }
                    >
                      破壞此卡
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {sidebarTab === 'chat' && (
            <div style={{ display: 'flex', flexDirection: 'column', height: '100%', gap: 8 }}>
              <div style={{ flex: 1, overflowY: 'auto' }}>
                {chatMessages.length === 0 ? (
                  <div style={{ color: 'var(--text-muted)', textAlign: 'center', marginTop: 20 }}>
                    尚無對話訊息
                  </div>
                ) : (
                  chatMessages.map((m, i) => (
                    <div key={i} className="log-item">
                      <strong style={{ color: 'var(--gold-bright)' }}>{m.sender}：</strong>
                      {m.message}
                    </div>
                  ))
                )}
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!chatInput.trim()) return;
                  onSendChat(chatInput.trim());
                  setChatInput('');
                }}
                style={{ display: 'flex', gap: 6 }}
              >
                <input
                  className="input"
                  style={{ padding: '6px 10px', fontSize: 12 }}
                  placeholder="輸入訊息..."
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                />
                <button type="submit" className="btn btn-primary btn-xs">
                  <Send size={13} />
                </button>
              </form>
            </div>
          )}
        </div>
      </aside>

      {/* Mulligan Modal */}
      {!isSpectator && state.phase === 'mulligan' && !me.mulliganDone && (
        <div className="modal-backdrop">
          <div className="modal-card" style={{ maxWidth: 640, textAlign: 'center' }}>
            <h2 style={{ margin: '0 0 6px', fontSize: 20 }}>起始手牌調度（Eternal Ver.17.0）</h2>
            <p style={{ margin: '0 0 18px', fontSize: 13, color: 'var(--text-secondary)' }}>
              先攻玩家：<strong>{state.players[state.firstPlayer].name}</strong>。您可以選擇保留這 4 張起始手牌，或全部洗回牌組重抽 4 張（僅限 1 次）。
            </p>
            <div style={{ display: 'flex', justifyContent: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 20 }}>
              {me.hand.map((inst) => {
                const c = catalog[inst.cardId];
                if (!c) return null;
                return (
                  <div key={inst.uid} style={{ width: 124 }}>
                    <img
                      src={c.image}
                      alt={c.name}
                      style={{ width: '100%', borderRadius: 7, border: '1px solid var(--border-strong)' }}
                    />
                    <div style={{ fontSize: 11, fontWeight: 700, marginTop: 4 }}>{c.name}</div>
                    <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>費用 {c.cost}</div>
                  </div>
                );
              })}
            </div>
            <div style={{ display: 'flex', justifyContent: 'center', gap: 12 }}>
              <button
                id="btn-mulligan-redraw"
                type="button"
                className="btn"
                onClick={() => onAction({ type: 'MULLIGAN', keep: false })}
              >
                全部洗回重抽 4 張
              </button>
              <button
                id="btn-mulligan-keep"
                type="button"
                className="btn btn-primary"
                onClick={() => onAction({ type: 'MULLIGAN', keep: true })}
              >
                保留手牌・開戰！
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Brave Leave Field Modal */}
      {!isSpectator &&
        state.battle.subStep === 'brave_leave_choice' &&
        state.battle.pendingBraveLeave?.playerIndex === viewerIdx && (
          <div className="modal-backdrop">
            <div className="modal-card" style={{ maxWidth: 460, textAlign: 'center' }}>
              <h2 style={{ margin: '0 0 10px', fontSize: 19 }}>合體靈魂離場處理</h2>
              <p style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 18 }}>
                合體對象已離場！是否將合體卡「
                <strong>{catalog[state.battle.pendingBraveLeave.brave.cardId]?.name}</strong>
                」從預備區放置能量以靈魂狀態留在場上？
              </p>
              <div style={{ display: 'flex', justifyContent: 'center', gap: 12 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    onAction({
                      type: 'RESOLVE_BRAVE_LEAVE',
                      keepOnField: false,
                      coresFromReserve: 0,
                    })
                  }
                >
                  一同移至廢棄區
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() =>
                    onAction({
                      type: 'RESOLVE_BRAVE_LEAVE',
                      keepOnField: true,
                      coresFromReserve:
                        catalog[state.battle.pendingBraveLeave!.brave.cardId]?.levels[0]?.core ?? 1,
                    })
                  }
                >
                  放置能量以靈魂狀態留場
                </button>
              </div>
            </div>
          </div>
        )}

      {/* Victory / Defeat Overlay */}
      {state.winner !== null && (
        <div className="modal-backdrop">
          <div className="modal-card" style={{ maxWidth: 460, textAlign: 'center' }}>
            <div style={{ fontSize: 13, color: 'var(--gold)', letterSpacing: '0.15em', marginBottom: 6 }}>
              MATCH FINISHED
            </div>
            <h2 style={{ margin: '0 0 10px', fontSize: 28 }}>
              {state.winner === viewerIdx ? '勝利！' : isSpectator ? '對戰結束' : '敗北'}
            </h2>
            <p style={{ color: 'var(--text-secondary)', fontSize: 14, marginBottom: 22 }}>
              勝者：<strong>{state.players[state.winner].name}</strong>
              <br />
              {state.winReason}
            </p>
            <button type="button" className="btn btn-primary" onClick={onLeaveRoom}>
              返回對戰大廳
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
