export type CardColor = 'red' | 'purple' | 'green' | 'white' | 'yellow' | 'blue';
export type ReductionColor = CardColor | 'any';
export type CardCategory = 'spirit' | 'brave' | 'nexus' | 'magic';
export type PlayerIndex = 0 | 1;

export const COLOR_LABELS_ZH: Record<CardColor, string> = {
  red: '紅',
  purple: '紫',
  green: '綠',
  white: '白',
  yellow: '黃',
  blue: '藍',
};

export const CATEGORY_LABELS_ZH: Record<CardCategory, string> = {
  spirit: '靈魂卡',
  brave: '合體卡',
  nexus: '核心卡',
  magic: '魔法卡',
};

export interface CardLevel {
  lv: number;
  core: number;
  bp: number | null;
}

export interface CardData {
  id: string;
  setCode: string;
  rarity: string;
  name: string;
  nameJa: string;
  category: CardCategory;
  colors: CardColor[];
  cost: number;
  reductions: ReductionColor[];
  systems: string[];
  systemsJa: string[];
  levels: CardLevel[];
  braveBp: number | null;
  braveCondition: string | null;
  braveConditionJa: string | null;
  symbols: number;
  effects: string[];
  effectsJa: string[];
  keywords: string[];
  image: string;
  officialUrl: string;
}

export interface SetInfo {
  code: string;
  prodid: string;
  nameJa: string;
  nameZh: string;
  arc: string;
}

export interface DeckList {
  id: string;
  name: string;
  description?: string;
  archetype?: string;
  primaryColor?: CardColor;
  cards: { cardId: string; count: number }[];
}

export interface CardInstance {
  uid: string;
  cardId: string;
}

export interface AttachedBrave {
  uid: string;
  cardId: string;
}

export interface FieldUnit {
  uid: string;
  cardId: string;
  owner: PlayerIndex;
  cores: number;
  hasSoulCore: boolean;
  exhausted: boolean;
  brave: AttachedBrave | null;
  braves?: AttachedBrave[];
  tempBpTurn: number;
  tempBpBattle: number;
  tempSymbolsTurn: number;
  tempKeywordsTurn: string[];
  assaultUsedThisTurn: number;
  cannotBeBlockedBattle: boolean;
  tempColorlessBattle?: boolean;
  cannotAttackTurn?: boolean;
  cannotBlockTurn?: boolean;
}

export interface FieldNexus {
  uid: string;
  cardId: string;
  owner: PlayerIndex;
  cores: number;
  hasSoulCore: boolean;
  exhausted: boolean;
}

export interface PlayerState {
  index: PlayerIndex;
  id: string;
  name: string;
  isAI: boolean;
  life: number;
  lifeHasSoulCore: boolean;
  reserve: number;
  reserveHasSoulCore: boolean;
  trashCores: number;
  trashHasSoulCore: boolean;
  deck: CardInstance[];
  hand: CardInstance[];
  trash: CardInstance[];
  field: FieldUnit[];
  nexuses: FieldNexus[];
  mulliganDone: boolean;
}

export type TurnPhase =
  | 'mulligan'
  | 'start'
  | 'core'
  | 'draw'
  | 'refresh'
  | 'main'
  | 'attack'
  | 'end';

export const PHASE_LABELS_ZH: Record<TurnPhase, string> = {
  mulligan: '起始調度',
  start: '開始階段',
  core: '能量階段',
  draw: '抽牌階段',
  refresh: '回復階段',
  main: '主要階段',
  attack: '攻擊階段',
  end: '結束階段',
};

export type BattleSubStep =
  | 'idle'
  | 'flash1'
  | 'block'
  | 'flash2'
  | 'brave_leave_choice';

export interface PendingBraveLeave {
  playerIndex: PlayerIndex;
  brave: AttachedBrave;
  reason: string;
  wasAttacker: boolean;
  wasBlocker: boolean;
  originalExhausted: boolean;
  destination?: 'trash' | 'hand' | 'deck_top' | 'deck_bottom';
  resumeSubStep?: BattleSubStep | 'finish_battle' | 'none';
}

export interface BattleState {
  subStep: BattleSubStep;
  attackerUid: string | null;
  blockerUid: string | null;
  forcedBlockerUid?: string | null;
  isDesignatedAttack?: boolean;
  flashTurn: PlayerIndex;
  flashConsecutivePasses: number;
  clashActive: boolean;
  curseActive: boolean;
  radianceActive: boolean;
  windstormCount: number;
  endAttackStepPending: boolean;
  preventLifeDamage: boolean;
  lifeFloorZeroProtected?: boolean;
  maxLifeLossThisBattle?: number | null;
  defenderMagicLocked: boolean;
  unblockableMaxBp: number | null;
  usedMagicsThisBattle: { playerIndex: PlayerIndex; uid: string; cardId: string }[];
  pendingBraveLeave: PendingBraveLeave | null;
  pendingBraveLeaves?: PendingBraveLeave[];
}

export interface GameLogEntry {
  id: number;
  turn: number;
  phase: TurnPhase;
  player: PlayerIndex | null;
  text: string;
  kind: 'system' | 'action' | 'effect' | 'battle' | 'manual';
}

export interface GameState {
  matchId: string;
  turnNumber: number;
  activePlayer: PlayerIndex;
  firstPlayer: PlayerIndex;
  phase: TurnPhase;
  players: [PlayerState, PlayerState];
  battle: BattleState;
  winner: PlayerIndex | null;
  winReason: string | null;
  logs: GameLogEntry[];
  nextLogId: number;
  nextUid: number;
}

export interface MaskedPlayerState extends Omit<PlayerState, 'deck' | 'hand'> {
  deckCount: number;
  handCount: number;
  hand: CardInstance[]; // empty for opponent unless viewer === player
}

export interface PublicGameState extends Omit<GameState, 'players'> {
  viewerIndex: PlayerIndex | 'spectator';
  players: [MaskedPlayerState, MaskedPlayerState];
}

export type CoreLocation =
  | { zone: 'reserve' }
  | { zone: 'unit'; uid: string }
  | { zone: 'nexus'; uid: string }
  | { zone: 'life' }
  | { zone: 'trash' }
  | { zone: 'void' };

export type GameAction =
  | { type: 'MULLIGAN'; keep: boolean }
  | { type: 'NEXT_PHASE' }
  | {
      type: 'SUMMON_SPIRIT';
      handUid: string;
      initialCores: number;
      useSoulCore?: boolean;
      targetUnitUid?: string; // for direct Brave summon onto a Spirit
      ascensionUnitUid?: string; // for 【転召】 tribute Spirit
      effectTargetUid?: string; // for targeted OnSummon effects
      effectTargetOwner?: PlayerIndex;
    }
  | {
      type: 'DEPLOY_NEXUS';
      handUid: string;
      initialCores?: number;
      useSoulCore?: boolean;
    }
  | {
      type: 'PLAY_MAGIC';
      handUid: string;
      timing: 'main' | 'flash';
      targetUid?: string;
      targetOwner?: PlayerIndex;
    }
  | {
      type: 'MOVE_CORE';
      from: CoreLocation;
      to: CoreLocation;
      amount: number;
      moveSoulCore?: boolean;
    }
  | {
      type: 'BRAVE_ATTACH';
      braveUnitUid: string;
      targetUnitUid: string;
    }
  | {
      type: 'BRAVE_SEPARATE';
      unitUid: string;
      braveUid?: string;
      coresForBrave: number;
    }
  | {
      type: 'BRAVE_SWAP';
      sourceUnitUid: string;
      targetUnitUid: string;
      braveUid?: string;
    }
  | {
      type: 'DECLARE_ATTACK';
      attackerUid: string;
      useAssaultNexusUid?: string;
      designatedTargetUid?: string;
    }
  | {
      type: 'FLASH_PASS';
    }
  | {
      type: 'FLASH_AWAKEN';
      targetUnitUid: string;
      sourceUnitUid?: string;
      fromReserve?: boolean;
      amount: number;
      moveSoulCore?: boolean;
    }
  | {
      type: 'FLASH_SWIFT_SUMMON';
      handUid: string;
      initialCores: number;
      useSoulCore?: boolean;
      effectTargetUid?: string;
      effectTargetOwner?: PlayerIndex;
    }
  | {
      type: 'DECLARE_BLOCK';
      blockerUid: string | null; // null = do not block
    }
  | {
      type: 'RESOLVE_BRAVE_LEAVE';
      keepOnField: boolean;
      coresFromReserve: number;
    }
  | {
      type: 'END_ATTACK_STEP';
    }
  | {
      type: 'SURRENDER';
    }
  | {
      type: 'MANUAL_ADJUST';
      op:
        | 'draw'
        | 'mill'
        | 'add_life'
        | 'sub_life'
        | 'add_reserve_core'
        | 'sub_reserve_core'
        | 'toggle_exhaust'
        | 'destroy_unit'
        | 'bounce_unit'
        | 'modify_bp'
        | 'recover_trash'
        | 'discard_hand'
        | 'free_summon';
      targetPlayer: PlayerIndex;
      targetUid?: string;
      amount?: number;
    };

export interface RoomSummary {
  roomId: string;
  name: string;
  isPrivate: boolean;
  hostName: string;
  playerCount: number;
  status: 'waiting' | 'playing' | 'finished';
  mode: 'pvp' | 'ai';
  createdAt: number;
}

export interface RoomDetail extends RoomSummary {
  players: {
    index: PlayerIndex;
    name: string;
    ready: boolean;
    isAI: boolean;
    deckName: string | null;
  }[];
  spectatorCount: number;
}

export type ClientWsMessage =
  | { type: 'LIST_ROOMS' }
  | {
      type: 'CREATE_ROOM';
      roomName: string;
      playerName: string;
      isPrivate: boolean;
      mode: 'pvp' | 'ai';
      deckId: string;
      customDeck?: DeckList;
      aiDeckId?: string;
    }
  | {
      type: 'JOIN_ROOM';
      roomId: string;
      playerName: string;
      deckId: string;
      customDeck?: DeckList;
      asSpectator?: boolean;
    }
  | {
      type: 'SELECT_DECK';
      deckId: string;
      customDeck?: DeckList;
    }
  | { type: 'SET_READY'; ready: boolean }
  | { type: 'LEAVE_ROOM' }
  | { type: 'GAME_ACTION'; action: GameAction }
  | { type: 'CHAT'; message: string };

export type ServerWsMessage =
  | { type: 'ROOM_LIST'; rooms: RoomSummary[] }
  | {
      type: 'ROOM_JOINED';
      room: RoomDetail;
      viewerIndex: PlayerIndex | 'spectator';
      playerId: string;
    }
  | { type: 'ROOM_UPDATE'; room: RoomDetail }
  | { type: 'GAME_STATE'; state: PublicGameState }
  | { type: 'CHAT_BROADCAST'; sender: string; message: string; timestamp: number }
  | { type: 'ERROR'; message: string };
