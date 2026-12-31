export type ColorIdx = 0 | 1 | 2 | 3;

export type SeatMode = "empty" | "human" | "ai";

export type PieceState = "hangar" | "launch" | "track" | "home" | "goal";

export type StackMovePolicy = "both" | "together_only" | "single_only";

export type StackCombat =
  | "majority_or_mutual"
  | "mutual_destroy"
  | "peel_one"
  | "attacker_wins_all";

export type ThreeSixesPenalty = "none" | "cancel_turn" | "return_last_piece" | "return_all_pieces";

export type OvershootRule = "bounce" | "win_anyway" | "exact_only";

export type WinEndMode = "first_winner" | "play_until_last";

export type AnimationSpeed = "normal" | "fast";

export type AiStyle = "balanced" | "aggressive" | "defensive";

export type TornadoSpawnMode = "fixed_rounds" | "random_range" | "probability";

export type TornadoDurationMode = "fixed" | "random_range" | "permanent";

export type TornadoTriggerOn = "pass" | "land";

export type TornadoEffect = "random_ring" | "retreat_range" | "back_to_hangar";

export type TornadoStackReaction = "scatter_all" | "move_together" | "peel_one";

export interface TornadoConfig {
  enabled: boolean;
  spawnMode: TornadoSpawnMode;
  spawnIntervalMin: number;
  spawnIntervalMax: number;
  spawnProbability: number; // 0..100
  initialCount: number;
  maxActive: number;
  durationMode: TornadoDurationMode;
  durationMin: number;
  durationMax: number;
  triggerOn: TornadoTriggerOn;
  consumeOnTrigger: boolean;
  allowSpawnOnOccupied: boolean;
  avoidSpecialTiles: boolean;
  driftPerRound: number; // 0 = stationary, 1..3 = max cells drifted per round
  effect: TornadoEffect;
  retreatMin: number;
  retreatMax: number;
  stackReaction: TornadoStackReaction;
  triggerLandingEffects: boolean;
}

export interface RulesConfig {
  takeoffRolls: number[];
  startingOnLaunch: number; // 0 or 1
  extraRollOnSix: boolean;
  threeSixesPenalty: ThreeSixesPenalty;
  enableJump: boolean;
  enableFlight: boolean;
  allowJumpThenFly: boolean;
  allowFlyThenJump: boolean;
  enableAirCapture: boolean;
  stackEnabled: boolean;
  stackMovePolicy: StackMovePolicy;
  stackRoadblock: boolean;
  stackCombat: StackCombat;
  stackCanJump: boolean;
  stackCanFly: boolean;
  overshootRule: OvershootRule;
  piecesToWin: number; // 2, 3, or 4
  winEndMode: WinEndMode;
  animationSpeed: AnimationSpeed;
  tornado: TornadoConfig;
}

export interface RulesPreset {
  name: string;
  description: string;
  builtIn: boolean;
  rules: RulesConfig;
}

export interface Piece {
  id: string; // e.g., "red_0"
  colorIdx: ColorIdx;
  pieceIndex: number; // 0..3
  state: PieceState;
  /**
   * Relative step for this color:
   * -2 = hangar
   *  0 = launch pad
   *  1..50 = outer shared ring
   * 51..55 = own home runway
   * 56 = center goal
   */
  relStep: number;
}

export interface ActiveTornado {
  id: string;
  ringIndex: number; // 0..51
  remainingRounds: number | null; // null = permanent
  source: "initial" | "dynamic";
}

export interface SeatState {
  colorIdx: ColorIdx;
  mode: SeatMode;
  ownerToken: string | null;
  ownerName: string | null;
  connected: boolean;
  ready: boolean;
  autoPlay?: boolean;
  aiStrength?: number;
  aiStyle?: AiStyle;
}

export type MoveKind = "takeoff" | "move" | "move_stack" | "split_stack";

export interface LegalMoveOption {
  moveId: string;
  kind: MoveKind;
  pieceIds: string[];
  fromNodeId: string;
  toNodeId: string;
  previewPath: string[];
  willJump: boolean;
  willFly: boolean;
  willCapture: boolean;
  willGoal: boolean;
  willHitTornado: boolean;
  willBounce: boolean;
  willStack: boolean;
  stackResultSize?: number;
  label: string;
}

export interface LogEntry {
  id: string;
  timestamp: number;
  text: string;
  colorIdx?: ColorIdx;
  kind?: "info" | "dice" | "capture" | "tornado" | "win" | "rule";
}

export type NotationAction =
  | "takeoff"
  | "move"
  | "move_stack"
  | "split_stack"
  | "no_move"
  | "three_six_penalty";

export interface NotationEntry {
  seq: number;
  round: number;
  timestamp: number;
  colorIdx: ColorIdx;
  actorName: string;
  dice: number;
  action: NotationAction;
  pieceLabel: string;
  fromLabel: string;
  toLabel: string;
  tags: string[];
  summary: string;
}

export interface MatchSeatSummary {
  colorIdx: ColorIdx;
  mode: SeatMode;
  ownerName: string;
  aiStrength?: number;
  aiStyle?: AiStyle;
}

export interface MatchHistorySummary {
  matchId: string;
  startedAt: number;
  endedAt: number;
  endReason: "completed" | "restarted";
  totalRounds: number;
  totalSteps: number;
  winnerColor: ColorIdx | null;
  rankings: ColorIdx[];
  seats: MatchSeatSummary[];
}

export interface MatchHistoryRecord extends MatchHistorySummary {
  rules: RulesConfig;
  notation: NotationEntry[];
}

export type AnimationEvent =
  | { type: "ROLL_DICE"; colorIdx: ColorIdx; value: number; consecutiveSixes: number }
  | { type: "THREE_SIX_PENALTY"; colorIdx: ColorIdx; penalty: ThreeSixesPenalty; returnedPieceId?: string; fromNodeId?: string; toNodeId?: string; returnedPieces?: Array<{ pieceId: string; fromNodeId: string; toNodeId: string }> }
  | { type: "TAKEOFF"; colorIdx: ColorIdx; pieceId: string; fromNodeId: string; toNodeId: string }
  | { type: "STEP"; colorIdx: ColorIdx; pieceIds: string[]; fromNodeId: string; toNodeId: string; stepIndex: number; totalSteps: number }
  | { type: "BOUNCE_STEP"; colorIdx: ColorIdx; pieceIds: string[]; fromNodeId: string; toNodeId: string; reason: "overshoot" | "roadblock" }
  | { type: "JUMP"; colorIdx: ColorIdx; pieceIds: string[]; fromNodeId: string; toNodeId: string }
  | { type: "FLY"; colorIdx: ColorIdx; pieceIds: string[]; fromNodeId: string; toNodeId: string; crossNodeId: string }
  | { type: "CAPTURE"; attackerColor: ColorIdx; victimColor: ColorIdx; victimPieceIds: string[]; fromNodeId: string; toNodeIds: string[]; isAirCapture: boolean; mutual?: boolean; repelled?: boolean; attackerReturned?: { pieceIds: string[]; toNodeIds: string[] } }
  | { type: "PIECE_GOAL"; colorIdx: ColorIdx; pieceIds: string[]; nodeId: string }
  | { type: "TORNADO_SPAWN"; tornado: ActiveTornado }
  | { type: "TORNADO_EXPIRE"; tornadoId: string; ringIndex: number }
  | { type: "TORNADO_DRIFT"; tornadoId: string; fromRingIndex: number; toRingIndex: number }
  | { type: "TORNADO_TRIGGER"; tornadoId: string; ringIndex: number; consumed: boolean; effect: TornadoEffect; moves: Array<{ pieceId: string; colorIdx: ColorIdx; fromNodeId: string; toNodeId: string; newState: PieceState; newRelStep: number }> }
  | { type: "TURN_CHANGE"; colorIdx: ColorIdx; roundNumber: number; extraTurn: boolean }
  | { type: "PLAYER_FINISH"; colorIdx: ColorIdx; rank: number }
  | { type: "GAME_WIN"; colorIdx: ColorIdx; rankings: ColorIdx[] };

export type TablePhase = "setup" | "playing" | "finished";

export type TurnSubPhase = "awaiting_roll" | "awaiting_move" | "animating";

export interface RestartRequest {
  fromToken: string;
  fromName: string;
  fromColorIdx: ColorIdx | null;
}

export interface TableState {
  seq?: number;
  phase: TablePhase;
  subPhase: TurnSubPhase;
  seats: SeatState[];
  rules: RulesConfig;
  activePresetName: string | null;
  presets: RulesPreset[];
  pieces: Piece[];
  tornados: ActiveTornado[];
  activeColorIdx: ColorIdx | null;
  roundNumber: number;
  lastRoll: number | null;
  consecutiveSixes: number;
  legalMoves: LegalMoveOption[];
  winnerColor: ColorIdx | null;
  rankings: ColorIdx[];
  logs: LogEntry[];
  gameStartedAt: number | null;
  notation: NotationEntry[];
  matchHistory: MatchHistorySummary[];
  restartRequest: RestartRequest | null;
  onlineCount: number;
}

export type WireTableState = Omit<
  TableState,
  "presets" | "matchHistory" | "notation" | "logs"
> & {
  presets?: RulesPreset[];
  matchHistory?: MatchHistorySummary[];
  notation?: NotationEntry[];
  notationAppend?: NotationEntry[];
  logs?: LogEntry[];
  logsAppend?: LogEntry[];
};

export interface RulesChangedNotice {
  byName: string;
  summary: string;
  timestamp: number;
}

export interface GameEventsPayload {
  batchId?: number;
  events: AnimationEvent[];
  state: WireTableState;
}
