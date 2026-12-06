import Peer, { type DataConnection } from 'peerjs';
import {
  applyGameAction,
  computeAIAction,
  createInitialGameState,
  maskGameState,
  validateDeck,
  type CardCatalog,
  type ClientWsMessage,
  type DeckList,
  type GameState,
  type PlayerIndex,
  type RoomDetail,
  type ServerWsMessage,
} from '@bs-web/shared';

type MsgListener = (msg: ServerWsMessage) => void;
type StatusListener = (info: { connected: boolean; modeLabel: string }) => void;

const PEER_PREFIX = 'bsweb-zodiac-';

function randomRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

/**
 * 統一對戰通訊層：
 * - 若偵測到自建 WebSocket 後端伺服器（本機 / Render），自動使用 WebSocket 伺服器模式
 * - 在 GitHub Pages 等純靜態環境下，自動切換為「免費無伺服器模式」：
 *   1. 單人 AI 實戰：直接於瀏覽器執行完整 Eternal Ver.17.0 規則引擎
 *   2. 公網雙人對戰：使用免費 PeerJS (WebRTC) 透過 6 碼房號點對點即時連線（房主端權威裁決並遮罩手牌）
 */
export class GameTransport {
  private ws: WebSocket | null = null;
  private mode: 'ws' | 'free-p2p' = 'free-p2p';
  private listeners = new Set<MsgListener>();
  private statusListeners = new Set<StatusListener>();

  private catalog: CardCatalog = {};
  private starterDecks: DeckList[] = [];

  // Local AI or P2P Host state
  private peer: Peer | null = null;
  private guestConn: DataConnection | null = null; // Host -> Guest
  private hostConn: DataConnection | null = null; // Guest -> Host
  private localRoom: {
    roomId: string;
    name: string;
    isPrivate: boolean;
    mode: 'pvp' | 'ai';
    hostName: string;
    hostDeck: DeckList;
    hostReady: boolean;
    guestName: string | null;
    guestDeck: DeckList | null;
    guestReady: boolean;
    guestIsAI: boolean;
    state: GameState | null;
    aiTimer: number | null;
  } | null = null;
  private isHost = false;
  private localPlayerId = `p_${Math.random().toString(36).slice(2, 10)}`;

  public initData(catalog: CardCatalog, starterDecks: DeckList[]): void {
    this.catalog = catalog;
    this.starterDecks = starterDecks;
  }

  public async connect(useWebSocketServer: boolean): Promise<void> {
    if (!useWebSocketServer) {
      this.mode = 'free-p2p';
      this.emitStatus({ connected: true, modeLabel: '免費公網模式（AI＋P2P房號聯機）' });
      this.emit({ type: 'ROOM_LIST', rooms: [] });
      return;
    }

    this.mode = 'ws';
    const envWs = import.meta.env.VITE_WS_URL as string | undefined;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = envWs || `${proto}//${window.location.host}/ws`;

    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.onopen = () => {
      this.emitStatus({ connected: true, modeLabel: 'WebSocket 聯機伺服器已連線' });
    };

    ws.onmessage = (ev) => {
      try {
        this.emit(JSON.parse(String(ev.data)) as ServerWsMessage);
      } catch {
        // ignore
      }
    };

    ws.onerror = () => {
      // Fallback gracefully to free local/P2P mode if WS unreachable
      if (this.mode === 'ws') {
        this.ws?.close();
        this.ws = null;
        this.mode = 'free-p2p';
        this.emitStatus({ connected: true, modeLabel: '免費公網模式（AI＋P2P房號聯機）' });
      }
    };

    ws.onclose = () => {
      if (this.mode === 'ws') {
        this.emitStatus({ connected: false, modeLabel: '重新連線中...' });
        window.setTimeout(() => this.connect(true), 2000);
      }
    };
  }

  public send(msg: ClientWsMessage): void {
    if (this.mode === 'ws' && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
      return;
    }
    this.handleFreeModeMessage(msg);
  }

  public subscribe(fn: MsgListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  public onStatus(fn: StatusListener): () => void {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  private emit(msg: ServerWsMessage): void {
    for (const fn of this.listeners) fn(msg);
  }

  private emitStatus(info: { connected: boolean; modeLabel: string }): void {
    for (const fn of this.statusListeners) fn(info);
  }

  private resolveDeck(deckId: string, customDeck?: DeckList): DeckList | null {
    if (customDeck && validateDeck(customDeck, this.catalog).valid) {
      return customDeck;
    }
    return this.starterDecks.find((d) => d.id === deckId) ?? this.starterDecks[0] ?? null;
  }

  private teardownP2P(): void {
    if (this.localRoom?.aiTimer) {
      window.clearTimeout(this.localRoom.aiTimer);
    }
    this.guestConn?.close();
    this.hostConn?.close();
    this.peer?.destroy();
    this.guestConn = null;
    this.hostConn = null;
    this.peer = null;
    this.localRoom = null;
    this.isHost = false;
  }

  private toRoomDetail(): RoomDetail | null {
    const r = this.localRoom;
    if (!r) return null;
    const players: RoomDetail['players'] = [
      {
        index: 0,
        name: r.hostName,
        ready: r.hostReady,
        isAI: false,
        deckName: r.hostDeck.name,
      },
    ];
    if (r.guestName) {
      players.push({
        index: 1,
        name: r.guestName,
        ready: r.guestReady,
        isAI: r.guestIsAI,
        deckName: r.guestDeck?.name ?? null,
      });
    }
    return {
      roomId: r.roomId,
      name: r.name,
      isPrivate: r.isPrivate,
      hostName: r.hostName,
      playerCount: players.length,
      status: r.state === null ? 'waiting' : r.state.winner !== null ? 'finished' : 'playing',
      mode: r.mode,
      createdAt: Date.now(),
      players,
      spectatorCount: 0,
    };
  }

  private handleFreeModeMessage(msg: ClientWsMessage): void {
    switch (msg.type) {
      case 'LIST_ROOMS':
        this.emit({ type: 'ROOM_LIST', rooms: [] });
        break;

      case 'LEAVE_ROOM':
        if (!this.isHost && this.hostConn?.open) {
          this.hostConn.send({ type: 'LEAVE_ROOM' } satisfies ClientWsMessage);
        }
        this.teardownP2P();
        break;

      case 'CREATE_ROOM': {
        this.teardownP2P();
        const hostDeck = this.resolveDeck(msg.deckId, msg.customDeck);
        if (!hostDeck) {
          this.emit({ type: 'ERROR', message: '找不到可用牌組' });
          return;
        }
        const roomId = randomRoomCode();
        this.isHost = true;

        if (msg.mode === 'ai') {
          const aiDeck =
            this.starterDecks.find((d) => d.id === msg.aiDeckId) ??
            this.starterDecks.find((d) => d.id !== hostDeck.id) ??
            this.starterDecks[0];

          this.localRoom = {
            roomId,
            name: msg.roomName || 'AI 實戰房',
            isPrivate: true,
            mode: 'ai',
            hostName: msg.playerName || '馬神彈',
            hostDeck,
            hostReady: true,
            guestName: `星界 AI（${aiDeck.name.split('・')[0]}）`,
            guestDeck: aiDeck,
            guestReady: true,
            guestIsAI: true,
            state: null,
            aiTimer: null,
          };

          const detail = this.toRoomDetail()!;
          this.emit({
            type: 'ROOM_JOINED',
            room: detail,
            viewerIndex: 0,
            playerId: this.localPlayerId,
          });
          this.startLocalMatch();
          return;
        }

        // Free Public P2P PvP Room via PeerJS WebRTC!
        this.localRoom = {
          roomId,
          name: msg.roomName || `${msg.playerName} 的公網對戰房`,
          isPrivate: true,
          mode: 'pvp',
          hostName: msg.playerName || '房主',
          hostDeck,
          hostReady: false,
          guestName: null,
          guestDeck: null,
          guestReady: false,
          guestIsAI: false,
          state: null,
          aiTimer: null,
        };

        const peer = new Peer(`${PEER_PREFIX}${roomId}`);
        this.peer = peer;

        peer.on('open', () => {
          const detail = this.toRoomDetail();
          if (detail) {
            this.emit({
              type: 'ROOM_JOINED',
              room: detail,
              viewerIndex: 0,
              playerId: this.localPlayerId,
            });
          }
        });

        peer.on('connection', (conn) => {
          if (this.guestConn && this.guestConn.open) {
            conn.on('open', () => {
              conn.send({ type: 'ERROR', message: '房間已滿（目前 2/2 人）' } satisfies ServerWsMessage);
              conn.close();
            });
            return;
          }
          this.guestConn = conn;
          conn.on('data', (raw) => {
            this.handleGuestPacket(raw as ClientWsMessage);
          });
          conn.on('close', () => {
            if (this.localRoom) {
              if (this.localRoom.state && this.localRoom.state.winner === null) {
                applyGameAction(this.localRoom.state, 1, { type: 'SURRENDER' }, this.catalog);
                this.syncLocalState();
              }
              this.localRoom.guestName = null;
              this.localRoom.guestDeck = null;
              this.localRoom.guestReady = false;
              const d = this.toRoomDetail();
              if (d) this.emit({ type: 'ROOM_UPDATE', room: d });
            }
            this.guestConn = null;
          });
        });

        peer.on('error', (err) => {
          this.emit({
            type: 'ERROR',
            message: `P2P 連線建立失敗（${err.type || err.message}），請重試一次。`,
          });
        });
        break;
      }

      case 'JOIN_ROOM': {
        this.teardownP2P();
        const code = msg.roomId.trim().toUpperCase();
        const guestDeck = this.resolveDeck(msg.deckId, msg.customDeck);
        if (!guestDeck) {
          this.emit({ type: 'ERROR', message: '牌組無效' });
          return;
        }
        this.isHost = false;
        const peer = new Peer();
        this.peer = peer;

        peer.on('open', () => {
          const conn = peer.connect(`${PEER_PREFIX}${code}`, { reliable: true });
          this.hostConn = conn;
          conn.on('open', () => {
            conn.send({
              type: 'JOIN_ROOM',
              roomId: code,
              playerName: msg.playerName || '挑戰者',
              deckId: guestDeck.id,
              customDeck: guestDeck,
            } satisfies ClientWsMessage);
          });
          conn.on('data', (raw) => {
            this.emit(raw as ServerWsMessage);
          });
          conn.on('close', () => {
            this.emit({ type: 'ERROR', message: '與房主的連線已中斷' });
          });
          conn.on('error', () => {
            this.emit({ type: 'ERROR', message: '找不到該房號或房主尚未開房' });
          });
        });

        peer.on('error', () => {
          this.emit({ type: 'ERROR', message: `無法連線至房號 ${code}，請確認房號是否正確且房主在線上` });
        });
        break;
      }

      default: {
        // Guest forwards actions to Host over WebRTC
        if (!this.isHost) {
          if (this.hostConn && this.hostConn.open) {
            this.hostConn.send(msg);
          } else {
            this.emit({ type: 'ERROR', message: '尚未連線至房主' });
          }
          return;
        }
        // Host handles its own seat (0)
        this.handleHostOrPlayerMessage(0, msg);
      }
    }
  }

  private handleGuestPacket(msg: ClientWsMessage): void {
    const r = this.localRoom;
    if (!r) return;
    if (msg.type === 'JOIN_ROOM') {
      const deck = this.resolveDeck(msg.deckId, msg.customDeck);
      if (!deck) {
        this.sendToGuest({ type: 'ERROR', message: '對手牌組無效' });
        return;
      }
      r.guestName = (msg.playerName || '挑戰者').slice(0, 20);
      r.guestDeck = deck;
      r.guestReady = false;
      const detail = this.toRoomDetail()!;
      this.sendToGuest({
        type: 'ROOM_JOINED',
        room: detail,
        viewerIndex: 1,
        playerId: 'guest_1',
      });
      this.broadcastRoomUpdate();
      return;
    }
    this.handleHostOrPlayerMessage(1, msg);
  }

  private handleHostOrPlayerMessage(seat: PlayerIndex, msg: ClientWsMessage): void {
    const r = this.localRoom;
    if (!r) return;

    if (msg.type === 'SELECT_DECK' && !r.state) {
      const deck = this.resolveDeck(msg.deckId, msg.customDeck);
      if (!deck) return;
      if (seat === 0) r.hostDeck = deck;
      else r.guestDeck = deck;
      this.broadcastRoomUpdate();
      return;
    }

    if (msg.type === 'SET_READY' && !r.state) {
      if (seat === 0) r.hostReady = Boolean(msg.ready);
      else r.guestReady = Boolean(msg.ready);
      this.broadcastRoomUpdate();
      if (r.hostReady && r.guestReady && r.guestDeck) {
        this.startLocalMatch();
      }
      return;
    }

    if (msg.type === 'CHAT') {
      const sender = seat === 0 ? r.hostName : r.guestName ?? '對手';
      const packet: ServerWsMessage = {
        type: 'CHAT_BROADCAST',
        sender,
        message: (msg.message || '').trim().slice(0, 200),
        timestamp: Date.now(),
      };
      this.emit(packet);
      this.sendToGuest(packet);
      return;
    }

    if (msg.type === 'GAME_ACTION' && r.state) {
      const res = applyGameAction(r.state, seat, msg.action, this.catalog);
      if (!res.ok) {
        const errPacket: ServerWsMessage = { type: 'ERROR', message: res.error || '無法執行此動作' };
        if (seat === 0) this.emit(errPacket);
        else this.sendToGuest(errPacket);
        return;
      }
      this.syncLocalState();
      if (r.state.winner !== null) {
        this.broadcastRoomUpdate();
      } else {
        this.scheduleLocalAIIfNeeded();
      }
    }
  }

  private startLocalMatch(): void {
    const r = this.localRoom;
    if (!r || !r.guestDeck) return;
    r.state = createInitialGameState(
      {
        matchId: `local_${r.roomId}_${Date.now()}`,
        p0: { id: 'p0', name: r.hostName, isAI: false, deck: r.hostDeck },
        p1: { id: 'p1', name: r.guestName ?? 'AI', isAI: r.guestIsAI, deck: r.guestDeck },
      },
      this.catalog
    );
    this.broadcastRoomUpdate();
    this.syncLocalState();
    this.scheduleLocalAIIfNeeded();
  }

  private scheduleLocalAIIfNeeded(): void {
    const r = this.localRoom;
    if (!r || !r.guestIsAI || !r.state || r.state.winner !== null) return;
    if (r.aiTimer) {
      window.clearTimeout(r.aiTimer);
      r.aiTimer = null;
    }
    const next = computeAIAction(r.state, 1, this.catalog);
    if (!next) return;

    r.aiTimer = window.setTimeout(() => {
      if (!this.localRoom || !this.localRoom.state || this.localRoom.state.winner !== null) return;
      this.localRoom.aiTimer = null;
      const act = computeAIAction(this.localRoom.state, 1, this.catalog);
      if (!act) return;
      const res = applyGameAction(this.localRoom.state, 1, act, this.catalog);
      if (res.ok) {
        this.syncLocalState();
        if (this.localRoom.state.winner !== null) {
          this.broadcastRoomUpdate();
        } else {
          this.scheduleLocalAIIfNeeded();
        }
      }
    }, 500);
  }

  private sendToGuest(msg: ServerWsMessage): void {
    if (this.guestConn && this.guestConn.open) {
      this.guestConn.send(msg);
    }
  }

  private broadcastRoomUpdate(): void {
    const detail = this.toRoomDetail();
    if (!detail) return;
    const packet: ServerWsMessage = { type: 'ROOM_UPDATE', room: detail };
    this.emit(packet);
    this.sendToGuest(packet);
  }

  private syncLocalState(): void {
    const r = this.localRoom;
    if (!r || !r.state) return;
    this.emit({ type: 'GAME_STATE', state: maskGameState(r.state, 0) });
    this.sendToGuest({ type: 'GAME_STATE', state: maskGameState(r.state, 1) });
  }
}

export const gameTransport = new GameTransport();
