import React, { useEffect, useMemo, useState } from 'react';
import type {
  CardCatalog,
  CardData,
  DeckList,
  GameAction,
  PlayerIndex,
  PublicGameState,
  RoomDetail,
  RoomSummary,
  SetInfo,
} from '@bs-web/shared';
import { BookOpen, Layers, Library, Swords } from 'lucide-react';
import { gameTransport } from './services/gameTransport';
import { assetUrl } from './utils/assetUrl';
import { LobbyView } from './components/LobbyView';
import { BattleArena } from './components/BattleArena';
import { DeckBuilderView } from './components/DeckBuilderView';
import { CardEncyclopedia } from './components/CardEncyclopedia';
import { RulesModal } from './components/RulesModal';

type NavTab = 'lobby' | 'deck' | 'cards';

const CUSTOM_DECKS_KEY = 'bs_web_custom_decks_v1';
const PLAYER_NAME_KEY = 'bs_web_player_name_v1';

export const App: React.FC = () => {
  const [tab, setTab] = useState<NavTab>('lobby');
  const [connected, setConnected] = useState(false);
  const [connLabel, setConnLabel] = useState('初始化中...');

  const [sets, setSets] = useState<SetInfo[]>([]);
  const [cards, setCards] = useState<CardData[]>([]);
  const [starterDecks, setStarterDecks] = useState<DeckList[]>([]);
  const [rules, setRules] = useState<Record<string, unknown>>({});
  const [loading, setLoading] = useState(true);

  const [customDecks, setCustomDecks] = useState<DeckList[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(CUSTOM_DECKS_KEY) || '[]');
    } catch {
      return [];
    }
  });
  const [playerName, setPlayerName] = useState<string>(() => {
    return localStorage.getItem(PLAYER_NAME_KEY) || '馬神彈';
  });
  const [selectedDeckId, setSelectedDeckId] = useState<string>('deck_zodiac_red');

  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [currentRoom, setCurrentRoom] = useState<RoomDetail | null>(null);
  const [viewerIndex, setViewerIndex] = useState<PlayerIndex | 'spectator' | null>(null);
  const [gameState, setGameState] = useState<PublicGameState | null>(null);
  const [chatMessages, setChatMessages] = useState<
    { sender: string; message: string; timestamp: number }[]
  >([]);
  const [toast, setToast] = useState<string | null>(null);
  const [showRules, setShowRules] = useState(false);

  const catalog: CardCatalog = useMemo(() => {
    const map: CardCatalog = {};
    for (const c of cards) map[c.id] = c;
    return map;
  }, [cards]);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((cur) => (cur === msg ? null : cur));
    }, 3600);
  };

  // Load cards/sets/decks/rules: prefer API if backend server exists, else load bundled static JSON (GitHub Pages free mode!)
  useEffect(() => {
    let cancelled = false;

    async function boot() {
      const envApi = (import.meta.env.VITE_API_URL as string | undefined) ?? '';
      let hasBackend = false;

      try {
        const healthResp = await fetch(`${envApi}/api/health`);
        if (healthResp.ok) {
          const ct = healthResp.headers.get('content-type') || '';
          if (ct.includes('application/json')) hasBackend = true;
        }
      } catch {
        hasBackend = false;
      }

      try {
        let sData: SetInfo[];
        let cData: CardData[];
        let dData: DeckList[];
        let rData: Record<string, unknown>;

        if (hasBackend) {
          [sData, cData, dData, rData] = await Promise.all([
            fetch(`${envApi}/api/sets`).then((r) => r.json()),
            fetch(`${envApi}/api/cards`).then((r) => r.json()),
            fetch(`${envApi}/api/starter-decks`).then((r) => r.json()),
            fetch(`${envApi}/api/rules`).then((r) => r.json()),
          ]);
        } else {
          [sData, cData, dData, rData] = await Promise.all([
            fetch(assetUrl('/data/sets.json')).then((r) => r.json()),
            fetch(assetUrl('/data/cards.json')).then((r) => r.json()),
            fetch(assetUrl('/data/starter_decks.json')).then((r) => r.json()),
            fetch(assetUrl('/data/rules_eternal_v17.json')).then((r) => r.json()),
          ]);
        }

        if (cancelled) return;
        const normalizedCards = cData.map((c) => ({
          ...c,
          image: assetUrl(c.image),
        }));
        const catMap: CardCatalog = {};
        for (const c of normalizedCards) catMap[c.id] = c;

        setSets(sData);
        setCards(normalizedCards);
        setStarterDecks(dData);
        setRules(rData);
        if (dData.length > 0) {
          setSelectedDeckId((prev) => (prev ? prev : dData[0].id));
        }

        gameTransport.initData(catMap, dData);
        await gameTransport.connect(hasBackend);
      } catch {
        if (!cancelled) {
          showToast('載入卡表資料失敗，請重新整理頁面。');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    boot();

    const unsubStatus = gameTransport.onStatus(({ connected: ok, modeLabel }) => {
      setConnected(ok);
      setConnLabel(modeLabel);
    });
    const unsubMsg = gameTransport.subscribe((msg) => {
      switch (msg.type) {
        case 'ROOM_LIST':
          setRooms(msg.rooms);
          break;
        case 'ROOM_JOINED':
          setCurrentRoom(msg.room);
          setViewerIndex(msg.viewerIndex);
          setChatMessages([]);
          setTab('lobby');
          break;
        case 'ROOM_UPDATE':
          setCurrentRoom(msg.room);
          break;
        case 'GAME_STATE':
          setGameState(msg.state);
          break;
        case 'CHAT_BROADCAST':
          setChatMessages((prev) => [
            ...prev.slice(-80),
            { sender: msg.sender, message: msg.message, timestamp: msg.timestamp },
          ]);
          break;
        case 'ERROR':
          showToast(msg.message);
          break;
      }
    });

    return () => {
      cancelled = true;
      unsubStatus();
      unsubMsg();
    };
  }, []);

  const handleChangePlayerName = (name: string) => {
    setPlayerName(name);
    localStorage.setItem(PLAYER_NAME_KEY, name);
  };

  const handleSaveCustomDeck = (deck: DeckList) => {
    setCustomDecks((prev) => {
      const next = prev.some((d) => d.id === deck.id)
        ? prev.map((d) => (d.id === deck.id ? deck : d))
        : [deck, ...prev];
      localStorage.setItem(CUSTOM_DECKS_KEY, JSON.stringify(next));
      return next;
    });
    setSelectedDeckId(deck.id);
  };

  const handleDeleteCustomDeck = (deckId: string) => {
    setCustomDecks((prev) => {
      const next = prev.filter((d) => d.id !== deckId);
      localStorage.setItem(CUSTOM_DECKS_KEY, JSON.stringify(next));
      return next;
    });
  };

  const findCustomDeck = (deckId: string) => customDecks.find((d) => d.id === deckId);

  const handleCreateRoom = (opts: {
    roomName: string;
    isPrivate: boolean;
    mode: 'pvp' | 'ai';
    aiDeckId?: string;
  }) => {
    gameTransport.send({
      type: 'CREATE_ROOM',
      roomName: opts.roomName,
      playerName: playerName.trim() || '卡片戰士',
      isPrivate: opts.isPrivate,
      mode: opts.mode,
      deckId: selectedDeckId,
      customDeck: findCustomDeck(selectedDeckId),
      aiDeckId: opts.aiDeckId,
    });
  };

  const handleJoinRoom = (roomId: string, asSpectator = false) => {
    gameTransport.send({
      type: 'JOIN_ROOM',
      roomId,
      playerName: playerName.trim() || '挑戰者',
      deckId: selectedDeckId,
      customDeck: findCustomDeck(selectedDeckId),
      asSpectator,
    });
  };

  const handleLeaveRoom = () => {
    gameTransport.send({ type: 'LEAVE_ROOM' });
    setCurrentRoom(null);
    setGameState(null);
    setViewerIndex(null);
  };

  const handleGameAction = (action: GameAction) => {
    gameTransport.send({ type: 'GAME_ACTION', action });
  };

  const inActiveMatch = Boolean(currentRoom && gameState);

  return (
    <div className="app-shell">
      <header className="top-nav">
        <div className="brand">
          <div className="brand-emblem">BS</div>
          <div>
            <div className="brand-title">Battle Spirits 十二星座篇</div>
            <div className="brand-sub">ETERNAL VER.17.0 • BS01–BS13</div>
          </div>
        </div>

        <nav className="nav-tabs" aria-label="主要導覽">
          <button
            type="button"
            className={`nav-tab ${tab === 'lobby' ? 'active' : ''}`}
            onClick={() => setTab('lobby')}
          >
            <Swords size={15} /> {inActiveMatch ? '回到戰場' : '線上大廳'}
          </button>
          <button
            type="button"
            className={`nav-tab ${tab === 'deck' ? 'active' : ''}`}
            onClick={() => setTab('deck')}
          >
            <Layers size={15} /> 牌組構築
          </button>
          <button
            type="button"
            className={`nav-tab ${tab === 'cards' ? 'active' : ''}`}
            onClick={() => setTab('cards')}
          >
            <Library size={15} /> 卡牌圖鑑
          </button>
          <button
            type="button"
            className="nav-tab"
            onClick={() => setShowRules(true)}
          >
            <BookOpen size={15} /> 官方規則
          </button>
        </nav>

        <div className="nav-status">
          <span className={`conn-dot ${connected ? 'online' : ''}`} />
          <span>{connLabel}</span>
        </div>
      </header>

      {loading ? (
        <div className="page-container" style={{ textAlign: 'center', paddingTop: 80, color: 'var(--text-secondary)' }}>
          正在載入 BS01–BS13 官方繁體中文卡表與十二星座篇資料...
        </div>
      ) : (
        <main style={{ flex: 1 }}>
          {tab === 'lobby' && inActiveMatch && gameState && currentRoom && (
            <BattleArena
              state={gameState}
              catalog={catalog}
              roomCode={currentRoom.roomId}
              chatMessages={chatMessages}
              onAction={handleGameAction}
              onSendChat={(message) => gameTransport.send({ type: 'CHAT', message })}
              onLeaveRoom={handleLeaveRoom}
              onOpenRules={() => setShowRules(true)}
            />
          )}

          {tab === 'lobby' && !inActiveMatch && (
            <LobbyView
              connected={connected}
              totalCards={cards.length}
              rooms={rooms}
              currentRoom={currentRoom}
              viewerIndex={viewerIndex}
              starterDecks={starterDecks}
              customDecks={customDecks}
              playerName={playerName}
              selectedDeckId={selectedDeckId}
              onChangePlayerName={handleChangePlayerName}
              onChangeDeckId={setSelectedDeckId}
              onCreateRoom={handleCreateRoom}
              onJoinRoom={handleJoinRoom}
              onRefreshRooms={() => gameTransport.send({ type: 'LIST_ROOMS' })}
              onSetReady={(ready) => gameTransport.send({ type: 'SET_READY', ready })}
              onLeaveRoom={handleLeaveRoom}
              onSelectRoomDeck={(deckId) =>
                gameTransport.send({
                  type: 'SELECT_DECK',
                  deckId,
                  customDeck: findCustomDeck(deckId),
                })
              }
            />
          )}

          {tab === 'deck' && (
            <DeckBuilderView
              cards={cards}
              catalog={catalog}
              sets={sets}
              starterDecks={starterDecks}
              customDecks={customDecks}
              onSaveDeck={handleSaveCustomDeck}
              onDeleteDeck={handleDeleteCustomDeck}
            />
          )}

          {tab === 'cards' && <CardEncyclopedia cards={cards} sets={sets} />}
        </main>
      )}

      {showRules && <RulesModal rules={rules} onClose={() => setShowRules(false)} />}

      {toast && (
        <div className="toast-banner" role="alert">
          {toast}
        </div>
      )}
    </div>
  );
};
