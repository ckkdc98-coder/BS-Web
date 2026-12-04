import React, { useState } from 'react';
import {
  COLOR_LABELS_ZH,
  type DeckList,
  type PlayerIndex,
  type RoomDetail,
  type RoomSummary,
} from '@bs-web/shared';
import {
  Bot,
  Check,
  Copy,
  Eye,
  KeyRound,
  LogOut,
  PlusCircle,
  RefreshCw,
  Swords,
  Users,
} from 'lucide-react';
import { assetUrl } from '../utils/assetUrl';

interface LobbyViewProps {
  connected: boolean;
  totalCards: number;
  rooms: RoomSummary[];
  currentRoom: RoomDetail | null;
  viewerIndex: PlayerIndex | 'spectator' | null;
  starterDecks: DeckList[];
  customDecks: DeckList[];
  playerName: string;
  selectedDeckId: string;
  onChangePlayerName: (name: string) => void;
  onChangeDeckId: (deckId: string) => void;
  onCreateRoom: (opts: {
    roomName: string;
    isPrivate: boolean;
    mode: 'pvp' | 'ai';
    aiDeckId?: string;
  }) => void;
  onJoinRoom: (roomId: string, asSpectator?: boolean) => void;
  onRefreshRooms: () => void;
  onSetReady: (ready: boolean) => void;
  onLeaveRoom: () => void;
  onSelectRoomDeck: (deckId: string) => void;
}

export const LobbyView: React.FC<LobbyViewProps> = ({
  connected,
  totalCards,
  rooms,
  currentRoom,
  viewerIndex,
  starterDecks,
  customDecks,
  playerName,
  selectedDeckId,
  onChangePlayerName,
  onChangeDeckId,
  onCreateRoom,
  onJoinRoom,
  onRefreshRooms,
  onSetReady,
  onLeaveRoom,
  onSelectRoomDeck,
}) => {
  const [roomName, setRoomName] = useState('');
  const [isPrivate, setIsPrivate] = useState(false);
  const [joinCode, setJoinCode] = useState('');
  const [aiDeckId, setAiDeckId] = useState(starterDecks[3]?.id ?? starterDecks[0]?.id ?? '');
  const [copiedCode, setCopiedCode] = useState(false);

  const allDecks = [...customDecks, ...starterDecks];

  // If currently inside a PvP Waiting Room (before match begins)
  if (currentRoom && currentRoom.status === 'waiting') {
    const mySlot =
      viewerIndex === 0 || viewerIndex === 1
        ? currentRoom.players.find((p) => p.index === viewerIndex)
        : undefined;

    return (
      <div className="page-container">
        <div className="waiting-box">
          <div className="panel-header">
            <div>
              <h1 style={{ margin: 0, fontSize: 22, fontWeight: 900 }}>{currentRoom.name}</h1>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 4 }}>
                分享右側房號給好友，即可從公網連線加入對戰！雙方準備就緒後立即開局。
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span className="room-code-pill">{currentRoom.roomId}</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  navigator.clipboard?.writeText(currentRoom.roomId);
                  setCopiedCode(true);
                  setTimeout(() => setCopiedCode(false), 1800);
                }}
              >
                {copiedCode ? <Check size={14} /> : <Copy size={14} />}
                {copiedCode ? '已複製' : '複製房號'}
              </button>
            </div>
          </div>

          <div className="seats-grid">
            {[0, 1].map((idx) => {
              const slot = currentRoom.players.find((p) => p.index === idx);
              return (
                <div key={idx} className={`seat-card ${slot?.ready ? 'ready' : ''}`}>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>
                    玩家 {idx + 1} 席位
                  </div>
                  {slot ? (
                    <>
                      <div style={{ fontSize: 17, fontWeight: 800 }}>{slot.name}</div>
                      <div style={{ fontSize: 12, color: 'var(--gold-bright)', marginTop: 4 }}>
                        使用牌組：{slot.deckName ?? '未選擇'}
                      </div>
                      <div style={{ marginTop: 10 }}>
                        <span className={`tag ${slot.ready ? 'tag-gold' : ''}`}>
                          {slot.ready ? '已準備就緒' : '等待準備中...'}
                        </span>
                      </div>
                    </>
                  ) : (
                    <div style={{ color: 'var(--text-muted)', padding: '18px 0', fontSize: 13 }}>
                      等待公網對手輸入房號加入...
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {mySlot && (
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: 240 }}>
                <select
                  className="select"
                  value={selectedDeckId}
                  onChange={(e) => {
                    onChangeDeckId(e.target.value);
                    onSelectRoomDeck(e.target.value);
                  }}
                >
                  {allDecks.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.id.startsWith('custom_') ? `★ 自訂｜${d.name}` : `官方預組｜${d.name}`}
                    </option>
                  ))}
                </select>
              </div>
              <div style={{ display: 'flex', gap: 10 }}>
                <button type="button" className="btn btn-danger" onClick={onLeaveRoom}>
                  <LogOut size={15} /> 離開房間
                </button>
                <button
                  type="button"
                  className={`btn ${mySlot.ready ? '' : 'btn-primary'}`}
                  onClick={() => onSetReady(!mySlot.ready)}
                >
                  <Swords size={15} /> {mySlot.ready ? '取消準備' : '準備完成！'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="page-container">
      {/* Hero */}
      <section className="lobby-hero">
        <div>
          <h1>Battle Spirits 十二星座篇・公網對戰平台</h1>
          <p>
            依據官方 <strong>Eternal Ver.17.0</strong> 規則手冊打造，收錄 BS01 第一彈至 BS13 星座編第 4 彈【星空之王者】全套繁體中文卡表與官方卡圖。
            支援 WebSocket 權威伺服器公網對戰、合體（Brave）、靈動時機攻防與 AI 實戰演練。
          </p>
          <div className="hero-metrics">
            <div className="metric-item">
              <strong>{totalCards.toLocaleString()}</strong>
              <span>官方收錄卡牌（BS01–BS13）</span>
            </div>
            <div className="metric-item">
              <strong>17 彈</strong>
              <span>含 SD01–SD03 與 BSC05 合體包</span>
            </div>
            <div className="metric-item">
              <strong>Ver.17.0</strong>
              <span>Eternal 官方流程與關鍵字引擎</span>
            </div>
          </div>
        </div>
        <div className="hero-showcase" aria-hidden="true">
          <img src={assetUrl('/cards/BS10/BS10-X01.webp')} alt="幻羅星龍蓋亞・阿修羅" className="showcase-card" />
          <img src={assetUrl('/cards/BS13/BS13-X01.webp')} alt="光龍騎神射手座・阿波羅龍" className="showcase-card" />
          <img src={assetUrl('/cards/BS12/BS12-X01.webp')} alt="獅機龍神強襲弗姆・雷歐" className="showcase-card" />
        </div>
      </section>

      <div className="lobby-grid">
        {/* Left Column: Player Identity + Instant AI + Create/Join Room */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div className="panel">
            <div className="panel-header">
              <h2 className="panel-title">
                <Swords size={17} color="var(--gold-bright)" /> 玩家與出戰牌組設定
              </h2>
            </div>

            <div className="form-field">
              <label htmlFor="player-name-input">戰士暱稱</label>
              <input
                id="player-name-input"
                className="input"
                value={playerName}
                onChange={(e) => onChangePlayerName(e.target.value)}
                maxLength={20}
                placeholder="輸入您的對戰暱稱"
              />
            </div>

            <div className="form-field">
              <label htmlFor="deck-select">出戰牌組</label>
              <select
                id="deck-select"
                className="select"
                value={selectedDeckId}
                onChange={(e) => onChangeDeckId(e.target.value)}
              >
                {customDecks.length > 0 && (
                  <optgroup label="我的自訂牌組">
                    {customDecks.map((d) => (
                      <option key={d.id} value={d.id}>
                        ★ {d.name}
                      </option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="十二星座篇官方代表預組">
                  {starterDecks.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </optgroup>
              </select>
            </div>

            {/* Instant AI Match */}
            <div
              style={{
                padding: 14,
                borderRadius: 10,
                background: 'var(--bg-table)',
                border: '1px solid var(--border-strong)',
                marginBottom: 14,
              }}
            >
              <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--gold-bright)', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
                <Bot size={15} /> 快速 AI 實戰練習
              </div>
              <div className="form-field" style={{ marginBottom: 10 }}>
                <label htmlFor="ai-deck-select">選擇 AI 對手牌組</label>
                <select
                  id="ai-deck-select"
                  className="select"
                  value={aiDeckId}
                  onChange={(e) => setAiDeckId(e.target.value)}
                >
                  {starterDecks.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>
              <button
                id="btn-start-ai"
                type="button"
                className="btn btn-primary"
                style={{ width: '100%' }}
                disabled={!connected}
                onClick={() =>
                  onCreateRoom({
                    roomName: `${playerName || '戰士'} VS AI`,
                    isPrivate: true,
                    mode: 'ai',
                    aiDeckId,
                  })
                }
              >
                <Bot size={16} /> 立即開始 AI 對戰
              </button>
            </div>

            {/* Create PvP Room */}
            <div style={{ borderTop: '1px solid var(--border-muted)', paddingTop: 14 }}>
              <div className="form-field">
                <label htmlFor="room-name-input">建立公網線上對戰房</label>
                <input
                  id="room-name-input"
                  className="input"
                  value={roomName}
                  onChange={(e) => setRoomName(e.target.value)}
                  placeholder="例如：星座編輕鬆交流房"
                  maxLength={30}
                />
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--text-secondary)', marginBottom: 12, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={isPrivate}
                  onChange={(e) => setIsPrivate(e.target.checked)}
                />
                設為私密房間（僅限憑 6 碼房號加入）
              </label>
              <button
                id="btn-create-pvp"
                type="button"
                className="btn"
                style={{ width: '100%' }}
                disabled={!connected}
                onClick={() =>
                  onCreateRoom({
                    roomName: roomName.trim() || `${playerName || '戰士'} 的星座對戰房`,
                    isPrivate,
                    mode: 'pvp',
                  })
                }
              >
                <PlusCircle size={15} /> 建立線上房間
              </button>
            </div>
          </div>

          {/* Join by Room Code */}
          <div className="panel">
            <div className="panel-header" style={{ marginBottom: 12 }}>
              <h2 className="panel-title">
                <KeyRound size={16} color="var(--gold-bright)" /> 憑房號加入 / 觀戰
              </h2>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                className="input"
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                placeholder="輸入 6 碼房號"
                maxLength={8}
                style={{ fontFamily: 'var(--font-mono)', letterSpacing: '0.1em' }}
              />
              <button
                type="button"
                className="btn btn-primary"
                disabled={!connected || joinCode.trim().length < 4}
                onClick={() => onJoinRoom(joinCode.trim(), false)}
              >
                加入
              </button>
            </div>
          </div>
        </div>

        {/* Right Column: Public Lobby Rooms + 6 Zodiac Starter Decks */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div className="panel">
            <div className="panel-header">
              <h2 className="panel-title">
                <Users size={17} color="var(--gold-bright)" /> 公網公開房間大廳（{rooms.length}）
              </h2>
              <button type="button" className="btn btn-sm" onClick={onRefreshRooms}>
                <RefreshCw size={13} /> 重新整理
              </button>
            </div>

            {rooms.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '28px 16px', color: 'var(--text-muted)', fontSize: 13 }}>
                目前沒有公開等待中的房間。您可以點擊左側建立公開房等待公網玩家挑戰，或直接開一場 AI 實戰！
              </div>
            ) : (
              <div className="room-list">
                {rooms.map((r) => (
                  <div key={r.roomId} className="room-row">
                    <div>
                      <div style={{ fontWeight: 800, fontSize: 14, display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span>{r.name}</span>
                        <span className="tag" style={{ fontFamily: 'var(--font-mono)' }}>{r.roomId}</span>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 3 }}>
                        房主：{r.hostName} ｜ 人數：{r.playerCount}/2 ｜ 狀態：
                        {r.status === 'waiting' ? '等待挑戰者' : r.status === 'playing' ? '激戰中' : '已結束'}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      {r.status === 'waiting' && r.playerCount < 2 && (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => onJoinRoom(r.roomId, false)}
                        >
                          加入對戰
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => onJoinRoom(r.roomId, true)}
                      >
                        <Eye size={13} /> 觀戰
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="panel">
            <div className="panel-header" style={{ marginBottom: 4 }}>
              <h2 className="panel-title">六大屬性・十二星座篇代表預組</h2>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>點擊即可切換出戰牌組</span>
            </div>
            <div className="starter-grid">
              {starterDecks.map((deck) => {
                const isSel = selectedDeckId === deck.id;
                return (
                  <button
                    key={deck.id}
                    type="button"
                    className={`starter-card ${isSel ? 'selected' : ''}`}
                    onClick={() => onChangeDeckId(deck.id)}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                      {deck.primaryColor && (
                        <span className={`attr-dot sm attr-${deck.primaryColor}`}>
                          {COLOR_LABELS_ZH[deck.primaryColor]}
                        </span>
                      )}
                      <strong style={{ fontSize: 14 }}>{deck.name}</strong>
                    </div>
                    {deck.archetype && (
                      <div style={{ fontSize: 11, color: 'var(--gold)', marginBottom: 5 }}>
                        {deck.archetype}
                      </div>
                    )}
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                      {deck.description}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
