import crypto from 'node:crypto';
import type WebSocket from 'ws';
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
  type RoomSummary,
  type ServerWsMessage,
} from '@bs-web/shared';

interface ConnectedClient {
  id: string;
  ws: WebSocket;
  name: string;
  roomId: string | null;
  seat: PlayerIndex | 'spectator' | null;
}

interface RoomSlot {
  index: PlayerIndex;
  clientId: string | null;
  name: string;
  isAI: boolean;
  ready: boolean;
  deck: DeckList | null;
}

interface GameRoom {
  roomId: string;
  name: string;
  isPrivate: boolean;
  mode: 'pvp' | 'ai';
  createdAt: number;
  slots: [RoomSlot | null, RoomSlot | null];
  spectators: Set<string>;
  state: GameState | null;
  aiTimer: NodeJS.Timeout | null;
}

function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

export class RoomManager {
  private clients = new Map<string, ConnectedClient>();
  private rooms = new Map<string, GameRoom>();

  constructor(
    private catalog: CardCatalog,
    private starterDecks: DeckList[]
  ) {}

  public registerConnection(ws: WebSocket): string {
    const id = `u_${crypto.randomUUID().slice(0, 10)}`;
    const client: ConnectedClient = {
      id,
      ws,
      name: '卡片戰士',
      roomId: null,
      seat: null,
    };
    this.clients.set(id, client);

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as ClientWsMessage;
        this.handleMessage(client, msg);
      } catch {
        this.send(client, { type: 'ERROR', message: '無效的訊息格式' });
      }
    });

    ws.on('close', () => {
      this.leaveRoom(client);
      this.clients.delete(id);
    });

    // Send initial lobby rooms immediately
    this.send(client, { type: 'ROOM_LIST', rooms: this.listPublicRooms() });
    return id;
  }

  private send(client: ConnectedClient, msg: ServerWsMessage): void {
    if (client.ws.readyState === 1) {
      client.ws.send(JSON.stringify(msg));
    }
  }

  private broadcastLobby(): void {
    const rooms = this.listPublicRooms();
    for (const c of this.clients.values()) {
      if (!c.roomId) {
        this.send(c, { type: 'ROOM_LIST', rooms });
      }
    }
  }

  public listPublicRooms(): RoomSummary[] {
    const list: RoomSummary[] = [];
    for (const room of this.rooms.values()) {
      if (room.isPrivate) continue;
      list.push(this.toRoomSummary(room));
    }
    return list.sort((a, b) => b.createdAt - a.createdAt);
  }

  private toRoomSummary(room: GameRoom): RoomSummary {
    const playerCount =
      (room.slots[0] ? 1 : 0) + (room.slots[1] ? 1 : 0);
    const status =
      room.state === null
        ? 'waiting'
        : room.state.winner !== null
          ? 'finished'
          : 'playing';
    return {
      roomId: room.roomId,
      name: room.name,
      isPrivate: room.isPrivate,
      hostName: room.slots[0]?.name ?? room.slots[1]?.name ?? '未知',
      playerCount,
      status,
      mode: room.mode,
      createdAt: room.createdAt,
    };
  }

  private toRoomDetail(room: GameRoom): RoomDetail {
    const players: RoomDetail['players'] = [];
    for (const s of room.slots) {
      if (s) {
        players.push({
          index: s.index,
          name: s.name,
          ready: s.ready,
          isAI: s.isAI,
          deckName: s.deck?.name ?? null,
        });
      }
    }
    return {
      ...this.toRoomSummary(room),
      players,
      spectatorCount: room.spectators.size,
    };
  }

  private resolveDeck(deckId: string, customDeck?: DeckList): DeckList | null {
    if (customDeck) {
      const chk = validateDeck(customDeck, this.catalog);
      if (chk.valid) return customDeck;
    }
    return (
      this.starterDecks.find((d) => d.id === deckId) ??
      this.starterDecks[0] ??
      null
    );
  }

  private handleMessage(client: ConnectedClient, msg: ClientWsMessage): void {
    switch (msg.type) {
      case 'LIST_ROOMS':
        this.send(client, { type: 'ROOM_LIST', rooms: this.listPublicRooms() });
        break;

      case 'CREATE_ROOM': {
        this.leaveRoom(client);
        client.name = (msg.playerName || '卡片戰士').trim().slice(0, 20);
        const deck = this.resolveDeck(msg.deckId, msg.customDeck);
        if (!deck) {
          this.send(client, { type: 'ERROR', message: '找不到可用的牌組資料' });
          return;
        }

        let roomId = generateRoomCode();
        while (this.rooms.has(roomId)) roomId = generateRoomCode();

        const room: GameRoom = {
          roomId,
          name: (msg.roomName || `${client.name} 的星座對戰房`).trim().slice(0, 32),
          isPrivate: Boolean(msg.isPrivate),
          mode: msg.mode,
          createdAt: Date.now(),
          slots: [
            {
              index: 0,
              clientId: client.id,
              name: client.name,
              isAI: false,
              ready: msg.mode === 'ai',
              deck,
            },
            null,
          ],
          spectators: new Set(),
          state: null,
          aiTimer: null,
        };

        if (msg.mode === 'ai') {
          const aiDeck =
            this.starterDecks.find((d) => d.id === msg.aiDeckId) ??
            this.starterDecks.find((d) => d.id !== deck.id) ??
            this.starterDecks[0];
          room.slots[1] = {
            index: 1,
            clientId: null,
            name: `星界 AI（${aiDeck.name.split('・')[0]}）`,
            isAI: true,
            ready: true,
            deck: aiDeck,
          };
        }

        this.rooms.set(roomId, room);
        client.roomId = roomId;
        client.seat = 0;

        this.send(client, {
          type: 'ROOM_JOINED',
          room: this.toRoomDetail(room),
          viewerIndex: 0,
          playerId: client.id,
        });

        if (msg.mode === 'ai') {
          this.startMatch(room);
        }
        this.broadcastLobby();
        break;
      }

      case 'JOIN_ROOM': {
        const room = this.rooms.get(msg.roomId.trim().toUpperCase());
        if (!room) {
          this.send(client, { type: 'ERROR', message: '找不到該房號，請確認房間代碼是否正確' });
          return;
        }
        this.leaveRoom(client);
        client.name = (msg.playerName || '挑戰者').trim().slice(0, 20);

        const wantsSpec = Boolean(msg.asSpectator);
        const freeIdx: PlayerIndex | null =
          !wantsSpec && !room.slots[0]
            ? 0
            : !wantsSpec && !room.slots[1]
              ? 1
              : null;

        if (freeIdx !== null && room.state === null) {
          const deck = this.resolveDeck(msg.deckId, msg.customDeck);
          if (!deck) {
            this.send(client, { type: 'ERROR', message: '牌組無效' });
            return;
          }
          room.slots[freeIdx] = {
            index: freeIdx,
            clientId: client.id,
            name: client.name,
            isAI: false,
            ready: false,
            deck,
          };
          client.roomId = room.roomId;
          client.seat = freeIdx;
        } else {
          room.spectators.add(client.id);
          client.roomId = room.roomId;
          client.seat = 'spectator';
        }

        this.send(client, {
          type: 'ROOM_JOINED',
          room: this.toRoomDetail(room),
          viewerIndex: client.seat,
          playerId: client.id,
        });
        this.broadcastRoomUpdate(room);
        if (room.state) {
          this.send(client, {
            type: 'GAME_STATE',
            state: maskGameState(room.state, client.seat),
          });
        }
        this.broadcastLobby();
        break;
      }

      case 'SELECT_DECK': {
        if (!client.roomId || client.seat === null || client.seat === 'spectator') return;
        const room = this.rooms.get(client.roomId);
        if (!room || room.state) return;
        const slot = room.slots[client.seat];
        if (!slot) return;
        const deck = this.resolveDeck(msg.deckId, msg.customDeck);
        if (!deck) {
          this.send(client, { type: 'ERROR', message: '無效的牌組（需 40 張以上且同名最多 3 張）' });
          return;
        }
        slot.deck = deck;
        this.broadcastRoomUpdate(room);
        break;
      }

      case 'SET_READY': {
        if (!client.roomId || client.seat === null || client.seat === 'spectator') return;
        const room = this.rooms.get(client.roomId);
        if (!room || room.state) return;
        const slot = room.slots[client.seat];
        if (!slot) return;
        slot.ready = Boolean(msg.ready);
        this.broadcastRoomUpdate(room);

        if (
          room.slots[0] &&
          room.slots[1] &&
          room.slots[0].ready &&
          room.slots[1].ready
        ) {
          this.startMatch(room);
        }
        break;
      }

      case 'LEAVE_ROOM':
        this.leaveRoom(client);
        this.send(client, { type: 'ROOM_LIST', rooms: this.listPublicRooms() });
        break;

      case 'GAME_ACTION': {
        if (!client.roomId || client.seat === null || client.seat === 'spectator') {
          this.send(client, { type: 'ERROR', message: '觀戰者無法操作對戰' });
          return;
        }
        const room = this.rooms.get(client.roomId);
        if (!room || !room.state) {
          this.send(client, { type: 'ERROR', message: '對戰尚未開始' });
          return;
        }
        const res = applyGameAction(room.state, client.seat, msg.action, this.catalog);
        if (!res.ok) {
          this.send(client, { type: 'ERROR', message: res.error || '無法執行該動作' });
          return;
        }
        this.broadcastGameState(room);
        if (room.state.winner !== null) {
          this.broadcastRoomUpdate(room);
          this.broadcastLobby();
        } else {
          this.scheduleAITurnIfNeeded(room);
        }
        break;
      }

      case 'CHAT': {
        if (!client.roomId) return;
        const room = this.rooms.get(client.roomId);
        if (!room) return;
        const text = (msg.message || '').trim().slice(0, 200);
        if (!text) return;
        this.broadcastToRoom(room, {
          type: 'CHAT_BROADCAST',
          sender: client.name,
          message: text,
          timestamp: Date.now(),
        });
        break;
      }
    }
  }

  private startMatch(room: GameRoom): void {
    const s0 = room.slots[0];
    const s1 = room.slots[1];
    if (!s0 || !s1 || !s0.deck || !s1.deck) return;

    room.state = createInitialGameState(
      {
        matchId: `m_${room.roomId}_${Date.now()}`,
        p0: { id: s0.clientId ?? 'ai_0', name: s0.name, isAI: s0.isAI, deck: s0.deck },
        p1: { id: s1.clientId ?? 'ai_1', name: s1.name, isAI: s1.isAI, deck: s1.deck },
      },
      this.catalog
    );

    this.broadcastRoomUpdate(room);
    this.broadcastGameState(room);
    this.broadcastLobby();
    this.scheduleAITurnIfNeeded(room);
  }

  private scheduleAITurnIfNeeded(room: GameRoom): void {
    if (room.aiTimer) {
      clearTimeout(room.aiTimer);
      room.aiTimer = null;
    }
    if (!room.state || room.state.winner !== null) return;

    const aiSeat: PlayerIndex | null = room.slots[1]?.isAI
      ? 1
      : room.slots[0]?.isAI
        ? 0
        : null;
    if (aiSeat === null) return;

    const nextAction = computeAIAction(room.state, aiSeat, this.catalog);
    if (!nextAction) return;

    room.aiTimer = setTimeout(() => {
      room.aiTimer = null;
      if (!room.state || room.state.winner !== null) return;
      const action = computeAIAction(room.state, aiSeat, this.catalog);
      if (!action) return;
      const res = applyGameAction(room.state, aiSeat, action, this.catalog);
      if (res.ok) {
        this.broadcastGameState(room);
        if (room.state.winner !== null) {
          this.broadcastRoomUpdate(room);
          this.broadcastLobby();
        } else {
          this.scheduleAITurnIfNeeded(room);
        }
      }
    }, 520);
  }

  private leaveRoom(client: ConnectedClient): void {
    if (!client.roomId) return;
    const room = this.rooms.get(client.roomId);
    const prevSeat = client.seat;
    client.roomId = null;
    client.seat = null;
    if (!room) return;

    if (prevSeat === 'spectator') {
      room.spectators.delete(client.id);
    } else if (prevSeat === 0 || prevSeat === 1) {
      if (room.state && room.state.winner === null) {
        // 對戰中離線視為對手獲勝
        applyGameAction(room.state, prevSeat, { type: 'SURRENDER' }, this.catalog);
        this.broadcastGameState(room);
      }
      if (room.slots[prevSeat]?.clientId === client.id) {
        room.slots[prevSeat] = null;
      }
    }

    const humanCount =
      (room.slots[0] && !room.slots[0].isAI ? 1 : 0) +
      (room.slots[1] && !room.slots[1].isAI ? 1 : 0) +
      room.spectators.size;

    if (humanCount === 0) {
      if (room.aiTimer) clearTimeout(room.aiTimer);
      this.rooms.delete(room.roomId);
    } else {
      this.broadcastRoomUpdate(room);
    }
    this.broadcastLobby();
  }

  private broadcastToRoom(room: GameRoom, msg: ServerWsMessage): void {
    for (const s of room.slots) {
      if (s?.clientId) {
        const c = this.clients.get(s.clientId);
        if (c) this.send(c, msg);
      }
    }
    for (const sid of room.spectators) {
      const c = this.clients.get(sid);
      if (c) this.send(c, msg);
    }
  }

  private broadcastRoomUpdate(room: GameRoom): void {
    this.broadcastToRoom(room, { type: 'ROOM_UPDATE', room: this.toRoomDetail(room) });
  }

  private broadcastGameState(room: GameRoom): void {
    if (!room.state) return;
    for (const s of room.slots) {
      if (s?.clientId) {
        const c = this.clients.get(s.clientId);
        if (c) {
          this.send(c, {
            type: 'GAME_STATE',
            state: maskGameState(room.state, s.index),
          });
        }
      }
    }
    for (const sid of room.spectators) {
      const c = this.clients.get(sid);
      if (c) {
        this.send(c, {
          type: 'GAME_STATE',
          state: maskGameState(room.state, 'spectator'),
        });
      }
    }
  }
}
