import { randomInt } from "node:crypto";
import { COLOR_METAS, formatNodeLabel, getPieceNodeId } from "../shared/board.js";
import type {
  ActiveTornado,
  AiStyle,
  AnimationEvent,
  AnimationSpeed,
  ColorIdx,
  GameEventsPayload,
  LegalMoveOption,
  LogEntry,
  MatchHistoryRecord,
  MatchHistorySummary,
  MatchSeatSummary,
  NotationAction,
  NotationEntry,
  Piece,
  RestartRequest,
  RulesChangedNotice,
  RulesConfig,
  RulesPreset,
  SeatMode,
  SeatState,
  TablePhase,
  TableState,
  TurnSubPhase,
  WireTableState
} from "../shared/types.js";
import {
  loadMatchHistory,
  saveMatchHistory,
  toHistorySummary
} from "./historyStore.js";
import {
  cloneRules,
  deleteCustomPreset,
  getDefaultPreset,
  loadAllPresets,
  loadLastRules,
  sanitizeRules,
  saveCustomPreset,
  saveLastRules,
  type PersistedSeatConfig
} from "./presetsStore.js";
import {
  chooseAiMove,
  computeLegalMoves,
  createInitialPieces,
  executeMove,
  resolveCombatOnTrack
} from "./rulesEngine.js";
import {
  initGameTornados,
  onRoundAdvance,
  type TornadoSpawnTracker
} from "./tornadoEngine.js";

export interface TableBroadcaster {
  emitState: (state: WireTableState, excludeSocketId?: string) => void;
  emitStateTo?: (socketId: string, state: TableState) => void;
  emitGameEvents: (payload: GameEventsPayload) => void;
  emitRulesChanged: (notice: RulesChangedNotice) => void;
  emitError: (socketId: string, message: string) => void;
}

interface SessionInfo {
  socketId: string;
  playerToken: string;
  playerName: string;
}

interface PendingTurnTransition {
  nextColorIdx: ColorIdx;
  nextRoundNumber: number;
  extraTurn: boolean;
  roundEvents: AnimationEvent[];
}

function isColorIdx(val: unknown): val is ColorIdx {
  return val === 0 || val === 1 || val === 2 || val === 3;
}

function isSeatMode(val: unknown): val is SeatMode {
  return val === "empty" || val === "human" || val === "ai";
}

function cleanPlayerName(name: unknown): string {
  if (typeof name !== "string") return "玩家";
  const trimmed = name.trim().slice(0, 20);
  return trimmed || "玩家";
}

function cleanToken(token: unknown, fallbackId: string): string {
  if (typeof token === "string" && token.trim().length >= 4) {
    return token.trim().slice(0, 64);
  }
  return `guest_${fallbackId}`;
}

function estimateBatchDurationMs(events: AnimationEvent[], speed: AnimationSpeed): number {
  const factor = speed === "fast" ? 0.55 : 1;
  let total = 0;
  for (const ev of events) {
    switch (ev.type) {
      case "ROLL_DICE": total += 720; break;
      case "TAKEOFF": total += 340; break;
      case "STEP": total += 200; break;
      case "BOUNCE_STEP": total += 220; break;
      case "JUMP": total += 380; break;
      case "FLY": total += 640; break;
      case "CAPTURE": total += 500; break;
      case "PIECE_GOAL": total += 540; break;
      case "THREE_SIX_PENALTY": total += 500; break;
      case "TORNADO_SPAWN":
      case "TORNADO_EXPIRE":
      case "TORNADO_DRIFT": total += 320; break;
      case "TORNADO_TRIGGER": total += 680; break;
      case "TURN_CHANGE": total += 140; break;
      case "PLAYER_FINISH": total += 720; break;
      case "GAME_WIN": total += 960; break;
    }
  }
  return Math.min(12000, Math.max(500, Math.round(total * factor) + 1200));
}

const MAX_MATCH_LOGS = 2000;

export function rollCryptoDice(): number {
  return randomInt(1, 7);
}

export class GameTable {
  private readonly broadcaster: TableBroadcaster;
  private readonly persistRules: boolean;
  private readonly persistHistory: boolean;
  private readonly rollDice: () => number;
  private readonly sessions = new Map<string, SessionInfo>();
  private readonly tokenSockets = new Map<string, Set<string>>();
  private readonly tokenNames = new Map<string, string>();

  private phase: TablePhase = "setup";
  private subPhase: TurnSubPhase = "awaiting_roll";
  private seats: SeatState[];
  private presets: RulesPreset[];
  private rules: RulesConfig;
  private activePresetName: string | null;

  private pieces: Piece[] = [];
  private tornados: ActiveTornado[] = [];
  private tornadoTracker: TornadoSpawnTracker = { nextSpawnInRounds: null };
  private activeColors: ColorIdx[] = [];
  private activeColorIdx: ColorIdx | null = null;
  private roundNumber = 1;
  private lastRoll: number | null = null;
  private consecutiveSixes = 0;
  private legalMoves: LegalMoveOption[] = [];
  private winnerColor: ColorIdx | null = null;
  private rankings: ColorIdx[] = [];
  private logs: LogEntry[] = [];
  private gameStartedAt: number | null = null;
  private notation: NotationEntry[] = [];
  private matchHistory: MatchHistoryRecord[] = [];
  private currentMatchId: string | null = null;
  private currentMatchArchived = false;
  private restartRequest: RestartRequest | null = null;
  private lastMovedPieceIdByColor = new Map<ColorIdx, string>();

  private animTimer: NodeJS.Timeout | null = null;
  private aiTimer: NodeJS.Timeout | null = null;
  private pendingTransition: PendingTurnTransition | null = null;
  private animAckTokens = new Set<string>();
  private animHiddenAckTokens = new Set<string>();
  private stateSeq = 0;
  private animBatchSeq = 0;
  private pendingAnimBatchId: number | null = null;
  private logSeq = 1;
  private dirtyPresets = false;
  private dirtyMatchHistory = false;
  private notationResetPending = false;
  private logsResetPending = false;
  private pendingNotationAppends: NotationEntry[] = [];
  private pendingLogAppends: LogEntry[] = [];

  constructor(
    broadcaster: TableBroadcaster,
    options?: { persistRules?: boolean; persistHistory?: boolean; rollDice?: () => number }
  ) {
    this.broadcaster = broadcaster;
    this.persistRules = options?.persistRules ?? true;
    this.persistHistory = options?.persistHistory ?? this.persistRules;
    this.rollDice = options?.rollDice ?? rollCryptoDice;
    if (this.persistHistory) {
      this.matchHistory = loadMatchHistory();
    }
    const remembered = this.persistRules ? loadLastRules() : null;
    const rememberedSeatByColor = new Map<ColorIdx, PersistedSeatConfig>();
    if (remembered?.seats) {
      for (const s of remembered.seats) {
        rememberedSeatByColor.set(s.colorIdx, s);
      }
    }
    this.seats = ([0, 1, 2, 3] as ColorIdx[]).map((colorIdx) => {
      const saved = rememberedSeatByColor.get(colorIdx);
      const mode: SeatMode =
        saved?.mode ?? (colorIdx === 0 || colorIdx === 2 ? "human" : "empty");
      const aiStrength = saved?.aiStrength ?? 100;
      const aiStyle: AiStyle = saved?.aiStyle ?? "balanced";
      if (mode === "ai") {
        return {
          colorIdx,
          mode,
          ownerToken: null,
          ownerName: "电脑 AI",
          connected: true,
          ready: true,
          autoPlay: false,
          aiStrength,
          aiStyle
        };
      }
      return {
        colorIdx,
        mode,
        ownerToken: null,
        ownerName: null,
        connected: false,
        ready: false,
        autoPlay: false,
        aiStrength,
        aiStyle
      };
    });
    this.presets = loadAllPresets();
    if (remembered) {
      this.rules = cloneRules(remembered.rules);
      this.activePresetName =
        remembered.activePresetName &&
        this.presets.some((p) => p.name === remembered.activePresetName)
          ? remembered.activePresetName
          : null;
    } else {
      const def = getDefaultPreset();
      this.rules = cloneRules(def.rules);
      this.activePresetName = def.name;
    }
    this.addLog(
      `全局棋桌已就绪，请先认领${COLOR_METAS[0].name}/${COLOR_METAS[2].name}或任意座位`,
      undefined,
      "info"
    );
  }

  private persistActiveRules(): void {
    if (!this.persistRules) return;
    try {
      const seatConfigs: PersistedSeatConfig[] = this.seats.map((s) => ({
        colorIdx: s.colorIdx,
        mode: s.mode,
        aiStrength: s.aiStrength ?? 100,
        aiStyle: s.aiStyle ?? "balanced"
      }));
      saveLastRules(this.rules, this.activePresetName, seatConfigs);
    } catch {
      // Never break gameplay on disk write error
    }
  }

  public getHealth(): { ok: true; phase: TablePhase; onlineCount: number } {
    return {
      ok: true,
      phase: this.phase,
      onlineCount: this.getOnlineCount()
    };
  }

  private getOnlineCount(): number {
    return this.tokenSockets.size;
  }

  private getSession(socketId: string): SessionInfo | null {
    return this.sessions.get(socketId) ?? null;
  }

  private buildCurrentMatchRecord(endReason: "completed" | "restarted"): MatchHistoryRecord {
    const seats: MatchSeatSummary[] = this.seats
      .filter((s) => s.mode !== "empty")
      .map((s) => ({
        colorIdx: s.colorIdx,
        mode: s.mode,
        ownerName: s.mode === "ai" ? "电脑 AI" : s.ownerName || "玩家",
        aiStrength: s.aiStrength ?? 100,
        aiStyle: s.aiStyle ?? "balanced"
      }));
    return {
      matchId:
        this.currentMatchId ??
        `match_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      startedAt: this.gameStartedAt ?? Date.now(),
      endedAt: Date.now(),
      endReason,
      totalRounds: this.roundNumber,
      totalSteps: this.notation.length,
      winnerColor: this.winnerColor,
      rankings: [...this.rankings],
      seats,
      rules: cloneRules(this.rules),
      notation: this.notation.map((n) => ({ ...n, tags: [...n.tags] }))
    };
  }

  private archiveCurrentMatch(endReason: "completed" | "restarted"): void {
    if (this.currentMatchArchived || this.notation.length === 0 || this.gameStartedAt === null) {
      return;
    }
    const record = this.buildCurrentMatchRecord(endReason);
    this.matchHistory.unshift(record);
    if (this.matchHistory.length > 200) {
      this.matchHistory.splice(200);
    }
    this.dirtyMatchHistory = true;
    this.currentMatchArchived = true;
    if (this.persistHistory) {
      try {
        saveMatchHistory(this.matchHistory);
      } catch {
        // Never break gameplay on disk write error
      }
    }
  }

  public getMatchHistorySummaries(): MatchHistorySummary[] {
    return this.matchHistory.map(toHistorySummary);
  }

  public getMatchHistoryRecord(matchId: string): MatchHistoryRecord | null {
    const found = this.matchHistory.find((r) => r.matchId === matchId);
    if (!found) return null;
    return {
      ...found,
      rankings: [...found.rankings],
      seats: found.seats.map((s) => ({ ...s })),
      rules: cloneRules(found.rules),
      notation: found.notation.map((n) => ({ ...n, tags: [...n.tags] }))
    };
  }

  public getAllMatchHistoryRecords(includeCurrentActive = false): MatchHistoryRecord[] {
    const out: MatchHistoryRecord[] = [];
    if (
      includeCurrentActive &&
      !this.currentMatchArchived &&
      this.notation.length > 0 &&
      this.gameStartedAt !== null
    ) {
      out.push(this.buildCurrentMatchRecord("restarted"));
    }
    for (const r of this.matchHistory) {
      out.push({
        ...r,
        rankings: [...r.rankings],
        seats: r.seats.map((s) => ({ ...s })),
        rules: cloneRules(r.rules),
        notation: r.notation.map((n) => ({ ...n, tags: [...n.tags] }))
      });
    }
    return out;
  }

  private addLog(
    text: string,
    colorIdx?: ColorIdx,
    kind: LogEntry["kind"] = "info"
  ): void {
    const entry: LogEntry = {
      id: `log_${Date.now().toString(36)}_${this.logSeq++}`,
      timestamp: Date.now(),
      text,
      colorIdx,
      kind
    };
    this.logs.push(entry);
    if (this.logs.length > MAX_MATCH_LOGS) {
      this.logs.splice(0, this.logs.length - MAX_MATCH_LOGS);
    }
    if (!this.logsResetPending) {
      this.pendingLogAppends.push({ ...entry });
      if (this.pendingLogAppends.length > MAX_MATCH_LOGS) {
        this.pendingLogAppends.splice(0, this.pendingLogAppends.length - MAX_MATCH_LOGS);
      }
    }
  }

  private getActorLabel(colorIdx: ColorIdx): string {
    const seat = this.seats[colorIdx];
    if (!seat) return "玩家";
    if (seat.mode === "ai") return "电脑 AI";
    const name = seat.ownerName || "玩家";
    return seat.autoPlay ? `${name} (托管)` : name;
  }

  private formatPieceLabel(pieceIds: string[], kind: NotationAction): string {
    if (pieceIds.length === 0) return "-";
    const nums = pieceIds.map((id) => {
      const idx = Number(id.split("_")[1]);
      return Number.isFinite(idx) ? `#${idx + 1}` : id;
    });
    if (kind === "move_stack" && nums.length > 1) {
      return `${nums.join("+")} (×${nums.length})`;
    }
    return nums.join("+");
  }

  private recordNotation(entry: Omit<NotationEntry, "seq" | "timestamp" | "summary">): void {
    const seq = this.notation.length + 1;
    const colorName = COLOR_METAS[entry.colorIdx].name;
    let body = "";
    if (entry.action === "three_six_penalty") {
      body = `连续 3 次 6 点触发惩罚`;
    } else if (entry.action === "no_move") {
      body = `无可行棋子`;
    } else {
      body = `${entry.pieceLabel} ${entry.fromLabel} → ${entry.toLabel}`;
    }
    const tagSuffix = entry.tags.length > 0 ? ` [${entry.tags.join(" / ")}]` : "";
    const summary = `#${seq} R${entry.round} ${colorName}(${entry.actorName}) 掷${entry.dice}：${body}${tagSuffix}`;
    const fullEntry: NotationEntry = {
      ...entry,
      seq,
      timestamp: Date.now(),
      summary
    };
    this.notation.push(fullEntry);
    if (this.notation.length > 2000) {
      this.notation.splice(0, this.notation.length - 2000);
    }
    if (!this.notationResetPending) {
      this.pendingNotationAppends.push({ ...fullEntry, tags: [...fullEntry.tags] });
      if (this.pendingNotationAppends.length > 2000) {
        this.pendingNotationAppends.splice(0, this.pendingNotationAppends.length - 2000);
      }
    }
  }

  private clearTimers(): void {
    if (this.animTimer) {
      clearTimeout(this.animTimer);
      this.animTimer = null;
    }
    if (this.aiTimer) {
      clearTimeout(this.aiTimer);
      this.aiTimer = null;
    }
  }

  public getState(): TableState {
    return {
      seq: this.stateSeq,
      phase: this.phase,
      subPhase: this.subPhase,
      seats: this.seats.map((s) => ({ ...s })),
      rules: cloneRules(this.rules),
      activePresetName: this.activePresetName,
      presets: this.presets.map((p) => ({ ...p, rules: cloneRules(p.rules) })),
      pieces: this.pieces.map((p) => ({ ...p })),
      tornados: this.tornados.map((t) => ({ ...t })),
      activeColorIdx: this.activeColorIdx,
      roundNumber: this.roundNumber,
      lastRoll: this.lastRoll,
      consecutiveSixes: this.consecutiveSixes,
      legalMoves: this.legalMoves.map((m) => ({
        ...m,
        pieceIds: [...m.pieceIds],
        previewPath: [...m.previewPath]
      })),
      winnerColor: this.winnerColor,
      rankings: [...this.rankings],
      logs: [...this.logs],
      gameStartedAt: this.gameStartedAt,
      notation: this.notation.map((n) => ({ ...n, tags: [...n.tags] })),
      matchHistory: this.matchHistory.map(toHistorySummary),
      restartRequest: this.restartRequest ? { ...this.restartRequest } : null,
      onlineCount: this.getOnlineCount()
    };
  }

  private buildWireState(): WireTableState {
    const wire: WireTableState = {
      seq: this.stateSeq,
      phase: this.phase,
      subPhase: this.subPhase,
      seats: this.seats.map((s) => ({ ...s })),
      rules: cloneRules(this.rules),
      activePresetName: this.activePresetName,
      pieces: this.pieces.map((p) => ({ ...p })),
      tornados: this.tornados.map((t) => ({ ...t })),
      activeColorIdx: this.activeColorIdx,
      roundNumber: this.roundNumber,
      lastRoll: this.lastRoll,
      consecutiveSixes: this.consecutiveSixes,
      legalMoves: this.legalMoves.map((m) => ({
        ...m,
        pieceIds: [...m.pieceIds],
        previewPath: [...m.previewPath]
      })),
      winnerColor: this.winnerColor,
      rankings: [...this.rankings],
      gameStartedAt: this.gameStartedAt,
      restartRequest: this.restartRequest ? { ...this.restartRequest } : null,
      onlineCount: this.getOnlineCount()
    };

    if (this.dirtyPresets) {
      wire.presets = this.presets.map((p) => ({ ...p, rules: cloneRules(p.rules) }));
      this.dirtyPresets = false;
    }
    if (this.dirtyMatchHistory) {
      wire.matchHistory = this.matchHistory.map(toHistorySummary);
      this.dirtyMatchHistory = false;
    }
    if (this.notationResetPending) {
      wire.notation = this.notation.map((n) => ({ ...n, tags: [...n.tags] }));
      this.notationResetPending = false;
      this.pendingNotationAppends = [];
    } else if (this.pendingNotationAppends.length > 0) {
      wire.notationAppend = this.pendingNotationAppends;
      this.pendingNotationAppends = [];
    }
    if (this.logsResetPending) {
      wire.logs = this.logs.map((l) => ({ ...l }));
      this.logsResetPending = false;
      this.pendingLogAppends = [];
    } else if (this.pendingLogAppends.length > 0) {
      wire.logsAppend = this.pendingLogAppends;
      this.pendingLogAppends = [];
    }
    return wire;
  }

  private broadcastState(excludeSocketId?: string): void {
    this.stateSeq += 1;
    this.broadcaster.emitState(this.buildWireState(), excludeSocketId);
  }

  private broadcastGameEvents(events: AnimationEvent[], batchId?: number): void {
    this.stateSeq += 1;
    this.broadcaster.emitGameEvents({
      batchId,
      events,
      state: this.buildWireState()
    });
  }

  private emitRulesChanged(byName: string, summary: string): void {
    this.broadcaster.emitRulesChanged({
      byName,
      summary,
      timestamp: Date.now()
    });
  }

  private isSeatAiControlled(seat: SeatState): boolean {
    return seat.mode === "ai" || (seat.mode === "human" && Boolean(seat.autoPlay));
  }

  private resetAllHumanReady(excludeToken?: string): boolean {
    let changed = false;
    for (const s of this.seats) {
      if (s.mode === "human" && s.ready && s.ownerToken !== excludeToken) {
        s.ready = false;
        changed = true;
      }
    }
    return changed;
  }

  private checkStartEligibility(): { ok: true } | { ok: false; reason: string } {
    const humanSeats = this.seats.filter((s) => s.mode === "human");
    if (humanSeats.some((s) => s.ownerToken === null)) {
      return { ok: false, reason: "仍有空置的人类座位未入座" };
    }
    const activeSeats = this.seats.filter(
      (s) => s.mode === "ai" || (s.mode === "human" && s.ownerToken !== null)
    );
    if (activeSeats.length < 2) {
      return { ok: false, reason: "至少需要 2 个已配置座位（真人或 AI）才能开始" };
    }
    if (humanSeats.some((s) => !s.connected)) {
      return { ok: false, reason: "有已入座玩家不在线，无法开始" };
    }
    if (humanSeats.length > 0 && humanSeats.some((s) => !s.ready)) {
      return { ok: false, reason: "请等待所有真人玩家点击准备" };
    }
    return { ok: true };
  }

  private getConnectedHumanTokensOnActiveSeats(): string[] {
    const tokens = new Set<string>();
    for (const s of this.seats) {
      if (
        s.mode === "human" &&
        s.ownerToken !== null &&
        this.tokenSockets.has(s.ownerToken)
      ) {
        tokens.add(s.ownerToken);
      }
    }
    return Array.from(tokens);
  }

  // ===== Connection lifecycle =====

  public onConnect(socketId: string, rawToken: unknown, rawName: unknown): void {
    const playerToken = cleanToken(rawToken, socketId);
    const playerName = cleanPlayerName(rawName);

    this.sessions.set(socketId, { socketId, playerToken, playerName });
    this.tokenNames.set(playerToken, playerName);

    let set = this.tokenSockets.get(playerToken);
    if (!set) {
      set = new Set<string>();
      this.tokenSockets.set(playerToken, set);
    }
    set.add(socketId);

    // Reconnect owned seats
    let reconnectedSeat = false;
    for (const seat of this.seats) {
      if (seat.ownerToken === playerToken) {
        seat.connected = true;
        seat.ownerName = playerName;
        reconnectedSeat = true;
      }
    }
    if (reconnectedSeat) {
      this.addLog(`${playerName} 已重新连接`, undefined, "info");
    }

    this.stateSeq += 1;
    const delta = this.buildWireState();
    if (this.broadcaster.emitStateTo) {
      this.broadcaster.emitStateTo(socketId, this.getState());
      this.broadcaster.emitState(delta, socketId);
    } else {
      this.broadcaster.emitState(delta);
    }
  }

  public onDisconnect(socketId: string): void {
    const session = this.sessions.get(socketId);
    if (!session) return;
    this.sessions.delete(socketId);

    const set = this.tokenSockets.get(session.playerToken);
    if (set) {
      set.delete(socketId);
      if (set.size === 0) {
        this.tokenSockets.delete(session.playerToken);
        if (this.phase === "setup") {
          for (const seat of this.seats) {
            if (seat.mode === "human" && seat.ownerToken === session.playerToken) {
              seat.ownerToken = null;
              seat.ownerName = null;
              seat.connected = false;
              seat.ready = false;
              seat.autoPlay = false;
              this.addLog(
                `${session.playerName} 离线，已自动释放${COLOR_METAS[seat.colorIdx].name}`,
                seat.colorIdx,
                "info"
              );
            }
          }
        } else {
          for (const seat of this.seats) {
            if (seat.ownerToken === session.playerToken) {
              seat.connected = false;
            }
          }
          // If someone dropped during animation wait, check if remaining acks complete
          if (this.phase === "playing" && this.subPhase === "animating") {
            this.checkAnimCompletion();
          }
        }
      }
    }

    this.broadcastState();
  }

  public onRename(socketId: string, rawName: unknown): void {
    const session = this.getSession(socketId);
    if (!session) return;
    const name = cleanPlayerName(rawName);
    session.playerName = name;
    this.tokenNames.set(session.playerToken, name);

    for (const s of this.sessions.values()) {
      if (s.playerToken === session.playerToken) {
        s.playerName = name;
      }
    }
    for (const seat of this.seats) {
      if (seat.ownerToken === session.playerToken) {
        seat.ownerName = name;
      }
    }
    this.broadcastState();
  }

  // ===== Seat management =====

  public onSeatClaim(socketId: string, colorIdx: unknown): void {
    const session = this.getSession(socketId);
    if (!session) return;
    if (this.phase !== "setup") {
      this.broadcaster.emitError(socketId, "对局进行中无法更改座位认领");
      return;
    }
    if (!isColorIdx(colorIdx)) {
      this.broadcaster.emitError(socketId, "无效的座位颜色");
      return;
    }

    const seat = this.seats[colorIdx];
    if (
      seat.mode === "human" &&
      seat.ownerToken !== null &&
      seat.ownerToken !== session.playerToken &&
      seat.connected
    ) {
      this.broadcaster.emitError(socketId, `${COLOR_METAS[colorIdx].name}已被 ${seat.ownerName} 占座`);
      return;
    }

    // Under 1B, the same player can hold multiple seats; reset ready across all of them so
    // the player never ends up half-ready / half-unready after claiming an extra seat.
    for (const s of this.seats) {
      if (s.mode === "human" && s.ownerToken === session.playerToken) {
        s.ready = false;
      }
    }

    seat.mode = "human";
    seat.ownerToken = session.playerToken;
    seat.ownerName = session.playerName;
    seat.connected = true;
    seat.ready = false;
    seat.autoPlay = false;

    this.addLog(`${session.playerName} 认领了${COLOR_METAS[colorIdx].name}`, colorIdx, "info");
    this.persistActiveRules();
    this.broadcastState();
  }

  public onSeatRelease(socketId: string, colorIdx: unknown): void {
    const session = this.getSession(socketId);
    if (!session) return;
    if (this.phase !== "setup") {
      this.broadcaster.emitError(socketId, "对局进行中无法退出座位");
      return;
    }
    if (!isColorIdx(colorIdx)) return;

    const seat = this.seats[colorIdx];
    if (seat.ownerToken !== session.playerToken) {
      this.broadcaster.emitError(socketId, "只能退出自己认领的座位");
      return;
    }

    seat.mode = "human";
    seat.ownerToken = null;
    seat.ownerName = null;
    seat.connected = false;
    seat.ready = false;
    seat.autoPlay = false;
    this.addLog(`${session.playerName} 离开了${COLOR_METAS[colorIdx].name}`, colorIdx, "info");
    this.persistActiveRules();
    this.broadcastState();
  }

  public onSeatSetMode(socketId: string, colorIdx: unknown, mode: unknown): void {
    const session = this.getSession(socketId);
    if (!session) return;
    if (this.phase !== "setup") {
      this.broadcaster.emitError(socketId, "对局进行中无法调整座位模式");
      return;
    }
    if (!isColorIdx(colorIdx) || !isSeatMode(mode)) {
      this.broadcaster.emitError(socketId, "无效的座位模式参数");
      return;
    }

    const seat = this.seats[colorIdx];
    if (
      seat.mode === "human" &&
      seat.ownerToken !== null &&
      seat.ownerToken !== session.playerToken &&
      seat.connected
    ) {
      this.broadcaster.emitError(
        socketId,
        `${COLOR_METAS[colorIdx].name}已被 ${seat.ownerName} 占座，无法更改模式`
      );
      return;
    }

    seat.mode = mode;
    seat.autoPlay = false;
    if (mode === "ai" || mode === "empty") {
      seat.ownerToken = null;
      seat.ownerName = mode === "ai" ? "电脑 AI" : null;
      seat.connected = mode === "ai";
      seat.ready = mode === "ai";
    } else if (seat.ownerToken === null) {
      seat.ownerName = null;
      seat.connected = false;
      seat.ready = false;
    }

    // Reset ready for OTHER human players so lineup changes never ambush them
    this.resetAllHumanReady(session.playerToken);

    const modeLabel = mode === "ai" ? "AI" : mode === "empty" ? "空位" : "真人";
    this.addLog(`${session.playerName} 将${COLOR_METAS[colorIdx].name}设为 ${modeLabel}`, colorIdx, "info");
    this.persistActiveRules();

    const humanSeats = this.seats.filter((s) => s.mode === "human");
    if (humanSeats.length > 0 && this.checkStartEligibility().ok) {
      this.startGameInternal();
      return;
    }
    this.broadcastState();
  }

  public onSeatTakeover(socketId: string, colorIdx: unknown): void {
    const session = this.getSession(socketId);
    if (!session) return;
    if (!isColorIdx(colorIdx)) return;

    const seat = this.seats[colorIdx];
    if (seat.mode !== "human") {
      this.broadcaster.emitError(socketId, "该座位不是真人座位");
      return;
    }
    if (seat.ownerToken !== null && seat.ownerToken !== session.playerToken && seat.connected) {
      this.broadcaster.emitError(socketId, "原玩家仍在线，无法接管");
      return;
    }

    seat.ownerToken = session.playerToken;
    seat.ownerName = session.playerName;
    seat.connected = true;
    seat.autoPlay = false;
    if (this.phase === "setup") {
      seat.ready = false;
    }
    this.addLog(`${session.playerName} 接管了${COLOR_METAS[colorIdx].name}`, colorIdx, "info");
    this.broadcastState();
  }

  public onSeatSetAutoPlay(socketId: string, colorIdx: unknown, autoPlay: unknown): void {
    const session = this.getSession(socketId);
    if (!session) return;
    if (this.phase !== "playing") {
      this.broadcaster.emitError(socketId, "对局进行中才可开启或取消托管");
      return;
    }

    let targets: SeatState[];
    if (isColorIdx(colorIdx)) {
      const seat = this.seats[colorIdx];
      if (seat.mode !== "human" || seat.ownerToken !== session.playerToken) {
        this.broadcaster.emitError(socketId, "只能切换自己座位的托管状态");
        return;
      }
      targets = [seat];
    } else {
      targets = this.seats.filter(
        (s) => s.mode === "human" && s.ownerToken === session.playerToken
      );
      if (targets.length === 0) {
        this.broadcaster.emitError(socketId, "你当前未入座，无法托管");
        return;
      }
    }

    const unfinishedTargets = targets.filter((s) => !this.rankings.includes(s.colorIdx));
    if (unfinishedTargets.length === 0) {
      this.broadcaster.emitError(socketId, "你已完成本局，无需托管");
      return;
    }

    const nextAuto = Boolean(autoPlay);
    let changed = false;
    for (const seat of unfinishedTargets) {
      if (Boolean(seat.autoPlay) !== nextAuto) {
        seat.autoPlay = nextAuto;
        changed = true;
        this.addLog(
          `${session.playerName} ${nextAuto ? "开启" : "取消"}了${COLOR_METAS[seat.colorIdx].name}托管`,
          seat.colorIdx,
          "info"
        );
      }
    }
    if (!changed) return;

    this.broadcastState();

    if (this.activeColorIdx !== null) {
      const activeSeat = this.seats[this.activeColorIdx];
      if (this.isSeatAiControlled(activeSeat)) {
        if (this.subPhase === "awaiting_roll" || this.subPhase === "awaiting_move") {
          this.maybeScheduleAiAction();
        } else if (this.subPhase === "animating") {
          this.checkAnimCompletion();
        }
      } else if (this.aiTimer) {
        clearTimeout(this.aiTimer);
        this.aiTimer = null;
      }
    }
  }

  public onSeatSetAiConfig(
    socketId: string,
    colorIdx: unknown,
    rawStrength: unknown,
    rawStyle: unknown
  ): void {
    const session = this.getSession(socketId);
    if (!session) return;
    if (this.phase !== "setup") {
      this.broadcaster.emitError(socketId, "对局进行中无法调整 AI 强度与风格");
      return;
    }
    if (!isColorIdx(colorIdx)) {
      this.broadcaster.emitError(socketId, "无效的座位颜色");
      return;
    }

    const seat = this.seats[colorIdx];
    if (seat.mode === "empty") {
      this.broadcaster.emitError(socketId, "空位无法设置 AI 强度");
      return;
    }
    if (seat.mode === "human" && seat.ownerToken !== session.playerToken) {
      this.broadcaster.emitError(socketId, "只能调整自己座位的托管 AI 设置");
      return;
    }

    let changed = false;
    if (rawStrength !== undefined) {
      const n = Number(rawStrength);
      if (Number.isFinite(n)) {
        const clamped = Math.max(25, Math.min(100, Math.round(n)));
        if ((seat.aiStrength ?? 100) !== clamped) {
          seat.aiStrength = clamped;
          changed = true;
        }
      }
    }
    if (rawStyle === "balanced" || rawStyle === "aggressive" || rawStyle === "defensive") {
      if ((seat.aiStyle ?? "balanced") !== rawStyle) {
        seat.aiStyle = rawStyle;
        changed = true;
      }
    }
    if (!changed) return;

    const styleNames: Record<AiStyle, string> = {
      balanced: "均衡",
      aggressive: "进攻",
      defensive: "稳健"
    };
    const roleLabel = seat.mode === "human" ? "托管 AI" : " AI";
    this.resetAllHumanReady();
    this.addLog(
      `${session.playerName} 将${COLOR_METAS[colorIdx].name}${roleLabel} 设为 大师 ${seat.aiStrength ?? 100}% · ${styleNames[seat.aiStyle ?? "balanced"]}`,
      colorIdx,
      "info"
    );
    this.persistActiveRules();
    this.broadcastState();
  }

  public onSeatReady(socketId: string, ready: unknown): void {
    const session = this.getSession(socketId);
    if (!session) return;
    if (this.phase !== "setup") return;

    const isReady = Boolean(ready);
    const owned = this.seats.filter(
      (s) => s.mode === "human" && s.ownerToken === session.playerToken
    );
    if (owned.length === 0) {
      this.broadcaster.emitError(socketId, "请先认领一个座位再准备");
      return;
    }
    for (const seat of owned) {
      seat.ready = isReady;
    }

    if (isReady && this.checkStartEligibility().ok) {
      this.startGameInternal();
      return;
    }

    this.broadcastState();
  }

  // ===== Rules & Presets =====

  public onRulesUpdate(
    socketId: string,
    rawRules: unknown,
    summary?: unknown
  ): void {
    const session = this.getSession(socketId);
    if (!session) return;
    if (this.phase !== "setup") {
      this.broadcaster.emitError(socketId, "对局进行中无法修改规则");
      return;
    }
    if (!rawRules || typeof rawRules !== "object") {
      this.broadcaster.emitError(socketId, "无效的规则配置");
      return;
    }

    this.rules = sanitizeRules(rawRules as Partial<RulesConfig>, this.rules);
    this.activePresetName = null;
    const text =
      typeof summary === "string" && summary.trim()
        ? summary.trim().slice(0, 80)
        : "调整了自定义规则";

    this.resetAllHumanReady();
    this.addLog(`${session.playerName}：${text}`, undefined, "rule");
    this.persistActiveRules();
    this.emitRulesChanged(session.playerName, text);
    this.broadcastState();
  }

  public onRulesApplyPreset(socketId: string, rawName: unknown): void {
    const session = this.getSession(socketId);
    if (!session) return;
    if (this.phase !== "setup") {
      this.broadcaster.emitError(socketId, "对局进行中无法切换预设");
      return;
    }
    const name = typeof rawName === "string" ? rawName.trim() : "";
    const preset = this.presets.find((p) => p.name === name);
    if (!preset) {
      this.broadcaster.emitError(socketId, "未找到该规则预设");
      return;
    }

    this.rules = cloneRules(preset.rules);
    this.activePresetName = preset.name;
    const summary = `切换预设为「${preset.name}」`;
    this.resetAllHumanReady();
    this.addLog(`${session.playerName}${summary}`, undefined, "rule");
    this.persistActiveRules();
    this.emitRulesChanged(session.playerName, summary);
    this.broadcastState();
  }

  public onRulesSavePreset(
    socketId: string,
    rawName: unknown,
    rawDescription?: unknown
  ): void {
    const session = this.getSession(socketId);
    if (!session) return;
    const name = typeof rawName === "string" ? rawName.trim() : "";
    const description =
      typeof rawDescription === "string" ? rawDescription.trim() : "自定义规则预设";

    try {
      const saved = saveCustomPreset(name, this.rules, description);
      this.presets = loadAllPresets();
      this.dirtyPresets = true;
      this.activePresetName = saved.name;
      const summary = `保存自定义预设「${saved.name}」`;
      this.addLog(`${session.playerName}${summary}`, undefined, "rule");
      this.persistActiveRules();
      this.emitRulesChanged(session.playerName, summary);
      this.broadcastState();
    } catch (err) {
      this.broadcaster.emitError(
        socketId,
        err instanceof Error ? err.message : "保存预设失败"
      );
    }
  }

  public onRulesDeletePreset(socketId: string, rawName: unknown): void {
    const session = this.getSession(socketId);
    if (!session) return;
    const name = typeof rawName === "string" ? rawName.trim() : "";

    try {
      const deleted = deleteCustomPreset(name);
      if (!deleted) {
        this.broadcaster.emitError(socketId, "未找到该自定义预设");
        return;
      }
      this.presets = loadAllPresets();
      this.dirtyPresets = true;
      if (this.activePresetName === name) {
        this.activePresetName = null;
        this.persistActiveRules();
      }
      this.addLog(`${session.playerName} 删除了预设「${name}」`, undefined, "rule");
      this.broadcastState();
    } catch (err) {
      this.broadcaster.emitError(
        socketId,
        err instanceof Error ? err.message : "删除预设失败"
      );
    }
  }

  // ===== Game Start & Turn Flow =====

  public onGameStart(socketId: string): void {
    const session = this.getSession(socketId);
    if (!session) return;
    if (this.phase !== "setup") {
      this.broadcaster.emitError(socketId, "对局已经在进行中");
      return;
    }

    const humanSeats = this.seats.filter((s) => s.mode === "human");
    if (humanSeats.some((s) => s.ownerToken === null)) {
      this.broadcaster.emitError(socketId, "仍有空置的人类座位未入座");
      return;
    }

    if (humanSeats.length > 0) {
      const callerOwned = humanSeats.filter((s) => s.ownerToken === session.playerToken);
      if (callerOwned.length === 0) {
        this.broadcaster.emitError(socketId, "请先入座再开始对局");
        return;
      }
      if (callerOwned.length === humanSeats.length) {
        for (const seat of callerOwned) {
          seat.ready = true;
        }
      }
    }

    const eligibility = this.checkStartEligibility();
    if (!eligibility.ok) {
      this.broadcaster.emitError(socketId, eligibility.reason);
      return;
    }

    this.startGameInternal();
  }

  private startGameInternal(): void {
    const activeSeats = this.seats.filter(
      (s) => s.mode === "ai" || (s.mode === "human" && s.ownerToken !== null)
    );
    if (activeSeats.length < 2) return;

    this.clearTimers();
    for (const seat of this.seats) {
      seat.autoPlay = false;
    }
    this.activeColors = activeSeats.map((s) => s.colorIdx);
    this.pieces = createInitialPieces(this.rules, this.activeColors);
    const tornadoInit = initGameTornados(this.rules.tornado, this.pieces);
    this.tornados = tornadoInit.tornados;
    this.tornadoTracker = tornadoInit.tracker;

    this.phase = "playing";
    this.subPhase = "awaiting_roll";
    this.activeColorIdx = this.activeColors[0];
    this.roundNumber = 1;
    this.lastRoll = null;
    this.consecutiveSixes = 0;
    this.legalMoves = [];
    this.winnerColor = null;
    this.rankings = [];
    this.gameStartedAt = Date.now();
    this.notation = [];
    this.notationResetPending = true;
    this.pendingNotationAppends = [];
    this.logs = [];
    this.logsResetPending = true;
    this.pendingLogAppends = [];
    this.currentMatchId = `match_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    this.currentMatchArchived = false;
    this.restartRequest = null;
    this.pendingTransition = null;
    this.pendingAnimBatchId = null;
    this.animAckTokens.clear();
    this.animHiddenAckTokens.clear();
    this.lastMovedPieceIdByColor.clear();

    const startEvents: AnimationEvent[] = [
      ...tornadoInit.events,
      {
        type: "TURN_CHANGE",
        colorIdx: this.activeColorIdx,
        roundNumber: 1,
        extraTurn: false
      }
    ];

    this.addLog(
      `对局开始！先手：${COLOR_METAS[this.activeColorIdx].name}`,
      this.activeColorIdx,
      "info"
    );
    this.broadcastGameEvents(startEvents);
    this.maybeScheduleAiAction();
  }

  public onGameRoll(socketId: string): void {
    const session = this.getSession(socketId);
    if (!session) return;
    if (this.phase !== "playing" || this.subPhase !== "awaiting_roll") return;
    if (this.activeColorIdx === null) return;

    const seat = this.seats[this.activeColorIdx];
    if (seat.mode !== "human" || seat.ownerToken !== session.playerToken) {
      this.broadcaster.emitError(socketId, "当前不是你的回合");
      return;
    }
    if (seat.autoPlay) {
      this.broadcaster.emitError(socketId, "当前处于托管状态，请先取消托管再手动操作");
      return;
    }

    this.performRoll();
  }

  public onGameMove(socketId: string, rawMoveId: unknown): void {
    const session = this.getSession(socketId);
    if (!session) return;
    if (this.phase !== "playing" || this.subPhase !== "awaiting_move") return;
    if (this.activeColorIdx === null) return;

    const seat = this.seats[this.activeColorIdx];
    if (seat.mode !== "human" || seat.ownerToken !== session.playerToken) {
      this.broadcaster.emitError(socketId, "当前不是你的回合");
      return;
    }
    if (seat.autoPlay) {
      this.broadcaster.emitError(socketId, "当前处于托管状态，请先取消托管再手动操作");
      return;
    }

    const moveId = typeof rawMoveId === "string" ? rawMoveId : "";
    const move = this.legalMoves.find((m) => m.moveId === moveId);
    if (!move) {
      this.broadcaster.emitError(socketId, "无效的走子选项");
      return;
    }

    this.performMove(move);
  }

  private performRoll(): void {
    if (this.activeColorIdx === null) return;
    const colorIdx = this.activeColorIdx;
    const dice = this.rollDice();
    this.lastRoll = dice;
    this.consecutiveSixes = dice === 6 ? this.consecutiveSixes + 1 : 0;

    const events: AnimationEvent[] = [
      {
        type: "ROLL_DICE",
        colorIdx,
        value: dice,
        consecutiveSixes: this.consecutiveSixes
      }
    ];

    this.addLog(`${COLOR_METAS[colorIdx].name} 掷出了 ${dice} 点`, colorIdx, "dice");

    // 3-sixes penalty check
    if (this.consecutiveSixes >= 3 && this.rules.threeSixesPenalty !== "none") {
      const penalty = this.rules.threeSixesPenalty;
      const returnedPieces: Array<{ pieceId: string; fromNodeId: string; toNodeId: string }> = [];

      if (penalty === "return_all_pieces") {
        const targets = this.pieces.filter(
          (p) => p.colorIdx === colorIdx && p.state !== "hangar" && p.state !== "goal"
        );
        for (const target of targets) {
          const fromNodeId = getPieceNodeId(target);
          target.state = "hangar";
          target.relStep = -2;
          const toNodeId = getPieceNodeId(target);
          returnedPieces.push({ pieceId: target.id, fromNodeId, toNodeId });
        }
      } else if (penalty === "return_last_piece") {
        const lastId = this.lastMovedPieceIdByColor.get(colorIdx);
        let target = lastId
          ? this.pieces.find(
              (p) =>
                p.id === lastId &&
                p.colorIdx === colorIdx &&
                p.state !== "hangar" &&
                p.state !== "goal"
            )
          : undefined;
        if (!target) {
          target = this.pieces
            .filter(
              (p) => p.colorIdx === colorIdx && p.state !== "hangar" && p.state !== "goal"
            )
            .sort((a, b) => b.relStep - a.relStep)[0];
        }
        if (target) {
          const fromNodeId = getPieceNodeId(target);
          target.state = "hangar";
          target.relStep = -2;
          const toNodeId = getPieceNodeId(target);
          returnedPieces.push({ pieceId: target.id, fromNodeId, toNodeId });
        }
      }

      const first = returnedPieces[0];
      events.push({
        type: "THREE_SIX_PENALTY",
        colorIdx,
        penalty,
        returnedPieceId: first?.pieceId,
        fromNodeId: first?.fromNodeId,
        toNodeId: first?.toNodeId,
        returnedPieces: returnedPieces.length > 0 ? returnedPieces : undefined
      });
      this.addLog(
        penalty === "return_all_pieces" && returnedPieces.length > 0
          ? `${COLOR_METAS[colorIdx].name} 连续三次 6 点，场上所有 ${returnedPieces.length} 架飞机退回机库并跳过回合`
          : penalty === "return_last_piece" && first
            ? `${COLOR_METAS[colorIdx].name} 连续三次 6 点，最后一架飞机退回机库并跳过回合`
            : `${COLOR_METAS[colorIdx].name} 连续三次 6 点，本回合取消`,
        colorIdx,
        "info"
      );

      const penaltyTags: string[] = ["三连6惩罚"];
      let penaltyPieceLabel = "-";
      let penaltyFromLabel = "-";
      let penaltyToLabel = "-";
      if (penalty === "return_all_pieces" && returnedPieces.length > 0) {
        penaltyTags.push(`全员退回×${returnedPieces.length}`);
        penaltyPieceLabel = this.formatPieceLabel(
          returnedPieces.map((rp) => rp.pieceId),
          "move_stack"
        );
        penaltyFromLabel = "场上";
        penaltyToLabel = "机库";
      } else if (penalty === "return_last_piece" && first) {
        penaltyTags.push("退回机库");
        penaltyPieceLabel = this.formatPieceLabel([first.pieceId], "move");
        penaltyFromLabel = formatNodeLabel(first.fromNodeId);
        penaltyToLabel = "机库";
      } else {
        penaltyTags.push("跳过回合");
      }
      this.recordNotation({
        round: this.roundNumber,
        colorIdx,
        actorName: this.getActorLabel(colorIdx),
        dice,
        action: "three_six_penalty",
        pieceLabel: penaltyPieceLabel,
        fromLabel: penaltyFromLabel,
        toLabel: penaltyToLabel,
        tags: penaltyTags
      });

      this.consecutiveSixes = 0;
      const transition = this.buildTurnTransition(false);
      this.beginAnimationWait(events, transition);
      return;
    }

    const moves = computeLegalMoves(
      this.pieces,
      colorIdx,
      dice,
      this.rules,
      this.tornados
    );

    if (moves.length === 0) {
      this.addLog(`${COLOR_METAS[colorIdx].name} 当前无可行棋子`, colorIdx, "info");
      const extraTurn = dice === 6 && this.rules.extraRollOnSix;
      this.recordNotation({
        round: this.roundNumber,
        colorIdx,
        actorName: this.getActorLabel(colorIdx),
        dice,
        action: "no_move",
        pieceLabel: "-",
        fromLabel: "-",
        toLabel: "-",
        tags: extraTurn ? ["无可行棋", "6点再掷"] : ["无可行棋"]
      });
      const transition = this.buildTurnTransition(extraTurn);
      this.beginAnimationWait(events, transition);
      return;
    }

    this.legalMoves = moves;
    this.subPhase = "awaiting_move";
    this.broadcastGameEvents(events);
    this.maybeScheduleAiAction();
  }

  private performMove(move: LegalMoveOption): void {
    if (this.activeColorIdx === null || this.lastRoll === null) return;
    const colorIdx = this.activeColorIdx;
    const dice = this.lastRoll;

    const result = executeMove(
      this.pieces,
      move,
      dice,
      this.rules,
      this.tornados
    );
    this.pieces = result.pieces;
    this.tornados = result.tornados;
    this.legalMoves = [];

    if (move.pieceIds.length > 0) {
      this.lastMovedPieceIdByColor.set(colorIdx, move.pieceIds[0]);
    }

    const events: AnimationEvent[] = [...result.events];
    const notationTags: string[] = [];
    if (move.kind === "takeoff") notationTags.push("起飞");
    else if (move.kind === "move_stack") notationTags.push("整叠走");
    else if (move.kind === "split_stack") notationTags.push("拆机");

    // Log highlights & collect structured notation tags
    for (const ev of result.events) {
      if (ev.type === "JUMP") {
        notationTags.push("跳跃");
      } else if (ev.type === "FLY") {
        notationTags.push("大飞");
      } else if (ev.type === "BOUNCE_STEP") {
        const tag = ev.reason === "roadblock" ? "路障反弹" : "终点回弹";
        if (!notationTags.includes(tag)) notationTags.push(tag);
      } else if (ev.type === "CAPTURE") {
        if (ev.isAirCapture) {
          notationTags.push(`空袭${COLOR_METAS[ev.victimColor].shortName}×${ev.victimPieceIds.length}`);
          this.addLog(
            `${COLOR_METAS[ev.attackerColor].name} 大飞横跨，击落${COLOR_METAS[ev.victimColor].name} ${ev.victimPieceIds.length} 架飞机！`,
            ev.attackerColor,
            "capture"
          );
        } else if (ev.repelled) {
          notationTags.push("撞叠机反被弹回");
          this.addLog(
            `${COLOR_METAS[ev.victimColor].name} 撞上${COLOR_METAS[ev.attackerColor].name}叠机，以少撞多反被弹回机库！`,
            ev.attackerColor,
            "capture"
          );
        } else if (ev.mutual) {
          notationTags.push("同归于尽");
          this.addLog(
            `${COLOR_METAS[ev.attackerColor].name} 与${COLOR_METAS[ev.victimColor].name} 同归于尽`,
            ev.attackerColor,
            "capture"
          );
        } else {
          notationTags.push(`撞回${COLOR_METAS[ev.victimColor].shortName}×${ev.victimPieceIds.length}`);
          this.addLog(
            `${COLOR_METAS[ev.attackerColor].name} 撞回${COLOR_METAS[ev.victimColor].name} ${ev.victimPieceIds.length} 架飞机！`,
            ev.attackerColor,
            "capture"
          );
        }
      } else if (ev.type === "TORNADO_TRIGGER") {
        notationTags.push(`龙卷风(${ev.ringIndex + 1})`);
        this.addLog(
          `第 ${ev.ringIndex + 1} 格龙卷风触发！卷走 ${ev.moves.length} 架飞机`,
          colorIdx,
          "tornado"
        );
      } else if (ev.type === "PIECE_GOAL") {
        notationTags.push(`进终点×${ev.pieceIds.length}`);
        this.addLog(
          `${COLOR_METAS[colorIdx].name} ${ev.pieceIds.length} 架飞机抵达终点！`,
          colorIdx,
          "win"
        );
      }
    }

    const pieceLabel = this.formatPieceLabel(move.pieceIds, move.kind);
    const fromLabel = formatNodeLabel(move.fromNodeId);
    const toLabel = formatNodeLabel(result.finalNodeId);

    // Check victory condition
    const goalCount = this.pieces.filter(
      (p) => p.colorIdx === colorIdx && p.state === "goal"
    ).length;

    if (goalCount >= this.rules.piecesToWin && !this.rankings.includes(colorIdx)) {
      this.rankings.push(colorIdx);
      const remaining = this.activeColors.filter((c) => !this.rankings.includes(c));

      if (this.rules.winEndMode === "first_winner" || remaining.length <= 1) {
        const scoreColor = (c: ColorIdx) => {
          let goals = 0;
          let progress = 0;
          let launched = 0;
          for (const p of this.pieces) {
            if (p.colorIdx !== c) continue;
            if (p.state === "goal") {
              goals += 1;
            } else if (p.state !== "hangar") {
              launched += 1;
              progress += Math.max(0, p.relStep);
            }
          }
          return { goals, progress, launched };
        };
        const sortedRemaining = [...remaining].sort((a, b) => {
          const sa = scoreColor(a);
          const sb = scoreColor(b);
          if (sb.goals !== sa.goals) return sb.goals - sa.goals;
          if (sb.progress !== sa.progress) return sb.progress - sa.progress;
          return sb.launched - sa.launched;
        });
        this.rankings = [...this.rankings, ...sortedRemaining];
        this.winnerColor = this.rankings[0];
        this.phase = "finished";
        this.subPhase = "awaiting_roll";
        this.clearTimers();
        this.pendingTransition = null;
        this.pendingAnimBatchId = null;
        this.animAckTokens.clear();
        this.animHiddenAckTokens.clear();

        notationTags.push(
          this.winnerColor === colorIdx ? "夺冠" : `完赛第${this.rankings.indexOf(colorIdx) + 1}名`
        );
        this.recordNotation({
          round: this.roundNumber,
          colorIdx,
          actorName: this.getActorLabel(colorIdx),
          dice,
          action: move.kind,
          pieceLabel,
          fromLabel,
          toLabel,
          tags: notationTags
        });
        this.archiveCurrentMatch("completed");

        events.push({
          type: "GAME_WIN",
          colorIdx: this.winnerColor,
          rankings: [...this.rankings]
        });
        if (this.rules.winEndMode === "play_until_last" && this.activeColors.length > 2) {
          this.addLog(
            `🎉 ${COLOR_METAS[colorIdx].name} 完赛，全员名次已决出！冠军：${COLOR_METAS[this.winnerColor].name}`,
            colorIdx,
            "win"
          );
        } else {
          this.addLog(`🎉 ${COLOR_METAS[this.winnerColor].name} 率先获胜！`, this.winnerColor, "win");
        }
        this.broadcastGameEvents(events);
        return;
      }

      // play_until_last with >= 2 unfinished players remaining
      for (const p of this.pieces) {
        if (p.colorIdx === colorIdx && p.state !== "goal") {
          p.state = "hangar";
          p.relStep = -2;
        }
      }
      this.seats[colorIdx].autoPlay = false;

      notationTags.push(`完赛第${this.rankings.length}名`);
      this.recordNotation({
        round: this.roundNumber,
        colorIdx,
        actorName: this.getActorLabel(colorIdx),
        dice,
        action: move.kind,
        pieceLabel,
        fromLabel,
        toLabel,
        tags: notationTags
      });

      events.push({
        type: "PLAYER_FINISH",
        colorIdx,
        rank: this.rankings.length
      });
      this.addLog(
        `🏆 ${COLOR_METAS[colorIdx].name} 完赛，锁定第 ${this.rankings.length} 名！其余 ${remaining.length} 家继续争夺剩余名次`,
        colorIdx,
        "win"
      );

      this.consecutiveSixes = 0;
      const transition = this.buildTurnTransition(false);
      this.beginAnimationWait(events, transition);
      return;
    }

    const extraTurn = dice === 6 && this.rules.extraRollOnSix;
    if (extraTurn) notationTags.push("6点再掷");
    this.recordNotation({
      round: this.roundNumber,
      colorIdx,
      actorName: this.getActorLabel(colorIdx),
      dice,
      action: move.kind,
      pieceLabel,
      fromLabel,
      toLabel,
      tags: notationTags
    });
    const transition = this.buildTurnTransition(extraTurn);
    this.beginAnimationWait(events, transition);
  }

  private buildTurnTransition(extraTurn: boolean): PendingTurnTransition {
    const curColor = this.activeColorIdx ?? this.activeColors[0];
    const effectiveExtraTurn = extraTurn && !this.rankings.includes(curColor);
    let nextColorIdx = curColor;
    let nextRoundNumber = this.roundNumber;
    let roundEvents: AnimationEvent[] = [];

    if (!effectiveExtraTurn && this.activeColors.length > 0) {
      const curIdx = this.activeColors.indexOf(curColor);
      for (let step = 1; step <= this.activeColors.length; step++) {
        const idx = (curIdx + step) % this.activeColors.length;
        const candidate = this.activeColors[idx];
        if (!this.rankings.includes(candidate)) {
          nextColorIdx = candidate;
          if (curIdx + step >= this.activeColors.length) {
            nextRoundNumber = this.roundNumber + 1;
            const adv = onRoundAdvance(
              this.rules,
              this.tornados,
              this.pieces,
              this.tornadoTracker,
              undefined,
              (moved, all, r) => resolveCombatOnTrack(moved, all, r).events
            );
            this.tornados = adv.tornados;
            this.tornadoTracker = adv.tracker;
            roundEvents = adv.events;
            for (const ev of roundEvents) {
              if (ev.type === "TORNADO_SPAWN") {
                this.addLog(
                  `第 ${ev.tornado.ringIndex + 1} 格出现新龙卷风`,
                  undefined,
                  "tornado"
                );
              } else if (ev.type === "TORNADO_EXPIRE") {
                this.addLog(
                  `第 ${ev.ringIndex + 1} 格的龙卷风消散`,
                  undefined,
                  "tornado"
                );
              }
            }
          }
          break;
        }
      }
    }

    return {
      nextColorIdx,
      nextRoundNumber,
      extraTurn: effectiveExtraTurn,
      roundEvents
    };
  }

  private beginAnimationWait(
    events: AnimationEvent[],
    transition: PendingTurnTransition
  ): void {
    this.clearTimers();
    this.subPhase = "animating";
    this.pendingTransition = transition;
    this.animAckTokens.clear();
    this.animHiddenAckTokens.clear();

    const fullEvents: AnimationEvent[] = [
      ...events,
      ...transition.roundEvents,
      {
        type: "TURN_CHANGE",
        colorIdx: transition.nextColorIdx,
        roundNumber: transition.nextRoundNumber,
        extraTurn: transition.extraTurn
      }
    ];

    const batchId = ++this.animBatchSeq;
    this.pendingAnimBatchId = batchId;
    this.broadcastGameEvents(fullEvents, batchId);

    // Server fallback timer so a disconnected or stalled browser never freezes the game
    const estMs = estimateBatchDurationMs(fullEvents, this.rules.animationSpeed);
    this.animTimer = setTimeout(() => {
      this.flushPendingTransition();
    }, estMs);
  }

  public onAnimDone(socketId: string, rawBatchId?: unknown, rawHidden?: unknown): void {
    const session = this.getSession(socketId);
    if (!session) return;
    if (this.phase !== "playing" || this.subPhase !== "animating") return;
    if (this.pendingAnimBatchId === null) return;
    if (rawBatchId !== undefined && rawBatchId !== this.pendingAnimBatchId) {
      return;
    }

    if (Boolean(rawHidden)) {
      if (!this.animAckTokens.has(session.playerToken)) {
        this.animHiddenAckTokens.add(session.playerToken);
      }
    } else {
      this.animHiddenAckTokens.delete(session.playerToken);
      this.animAckTokens.add(session.playerToken);
    }
    this.checkAnimCompletion();
  }

  private checkAnimCompletion(): void {
    if (!this.pendingTransition) return;
    const requiredTokens = this.getConnectedHumanTokensOnActiveSeats();
    const allConnectedAcked = requiredTokens.every(
      (t) => this.animAckTokens.has(t) || this.animHiddenAckTokens.has(t)
    );
    const activeSeat = this.activeColorIdx !== null ? this.seats[this.activeColorIdx] : null;
    if (
      activeSeat &&
      activeSeat.mode === "human" &&
      !activeSeat.autoPlay &&
      activeSeat.ownerToken &&
      this.tokenSockets.has(activeSeat.ownerToken)
    ) {
      if (this.animAckTokens.has(activeSeat.ownerToken) || allConnectedAcked) {
        this.flushPendingTransition();
      }
      return;
    }

    if (requiredTokens.length === 0 || this.animAckTokens.size >= 1 || allConnectedAcked) {
      this.flushPendingTransition();
    }
  }

  private flushPendingTransition(): void {
    if (this.animTimer) {
      clearTimeout(this.animTimer);
      this.animTimer = null;
    }
    const transition = this.pendingTransition;
    if (!transition || this.phase !== "playing") {
      this.pendingTransition = null;
      return;
    }
    this.pendingTransition = null;
    this.pendingAnimBatchId = null;
    this.animAckTokens.clear();
    this.animHiddenAckTokens.clear();

    this.activeColorIdx = transition.nextColorIdx;
    this.roundNumber = transition.nextRoundNumber;
    if (!transition.extraTurn) {
      this.consecutiveSixes = 0;
    }
    this.subPhase = "awaiting_roll";
    this.broadcastState();
    this.maybeScheduleAiAction();
  }

  private maybeScheduleAiAction(): void {
    if (this.aiTimer) {
      clearTimeout(this.aiTimer);
      this.aiTimer = null;
    }
    if (this.phase !== "playing" || this.activeColorIdx === null) return;
    const seat = this.seats[this.activeColorIdx];
    if (!this.isSeatAiControlled(seat)) return;

    const delay =
      this.subPhase === "awaiting_move"
        ? this.rules.animationSpeed === "fast"
          ? 460
          : 780
        : this.rules.animationSpeed === "fast"
          ? 220
          : 380;
    this.aiTimer = setTimeout(() => {
      this.aiTimer = null;
      if (this.phase !== "playing" || this.activeColorIdx === null) return;
      const currentSeat = this.seats[this.activeColorIdx];
      if (!this.isSeatAiControlled(currentSeat)) return;

      if (this.subPhase === "awaiting_roll") {
        this.performRoll();
      } else if (this.subPhase === "awaiting_move" && this.legalMoves.length > 0) {
        const chosen = chooseAiMove(
          this.legalMoves,
          this.pieces,
          this.rules,
          this.activeColorIdx,
          this.tornados,
          {
            dice: this.lastRoll ?? undefined,
            consecutiveSixes: this.consecutiveSixes,
            lastMovedPieceId: this.lastMovedPieceIdByColor.get(this.activeColorIdx) ?? null,
            activeColors: this.activeColors,
            rankings: this.rankings,
            aiStrength: currentSeat.aiStrength ?? 100,
            aiStyle: currentSeat.aiStyle ?? "balanced"
          }
        );
        this.performMove(chosen);
      }
    }, delay);
  }

  // ===== Restart Flow =====

  public onRequestRestart(socketId: string): void {
    const session = this.getSession(socketId);
    if (!session) return;
    if (this.phase === "setup") return;

    const connectedHumans = this.getConnectedHumanTokensOnActiveSeats();
    if (connectedHumans.length > 0 && !connectedHumans.includes(session.playerToken)) {
      this.broadcaster.emitError(socketId, "仅参战玩家可发起或响应重开");
      return;
    }

    if (this.restartRequest !== null) {
      if (this.restartRequest.fromToken === session.playerToken) {
        return;
      }
      this.resetToSetup(`${session.playerName} 也同意重开，返回备战`);
      return;
    }

    const otherConnectedHumans = this.getConnectedHumanTokensOnActiveSeats().filter(
      (t) => t !== session.playerToken
    );

    if (otherConnectedHumans.length === 0) {
      this.resetToSetup(`${session.playerName} 重开了棋桌`);
      return;
    }

    const ownedSeat = this.seats.find((s) => s.ownerToken === session.playerToken);
    this.restartRequest = {
      fromToken: session.playerToken,
      fromName: session.playerName,
      fromColorIdx: ownedSeat ? ownedSeat.colorIdx : null
    };
    this.addLog(`${session.playerName} 请求重开对局，等待对手确认`, ownedSeat?.colorIdx, "info");
    this.broadcastState();
  }

  public onRespondRestart(socketId: string, accept: unknown): void {
    const session = this.getSession(socketId);
    if (!session || !this.restartRequest) return;

    const connectedHumans = this.getConnectedHumanTokensOnActiveSeats();
    if (connectedHumans.length > 0 && !connectedHumans.includes(session.playerToken)) {
      this.broadcaster.emitError(socketId, "仅参战玩家可发起或响应重开");
      return;
    }

    const accepted = Boolean(accept);
    if (!accepted && this.restartRequest.fromToken === session.playerToken) {
      this.restartRequest = null;
      this.addLog(`${session.playerName} 取消了重开申请`, undefined, "info");
      this.broadcastState();
      return;
    }
    if (accepted) {
      this.resetToSetup(`${session.playerName} 同意了重开请求，返回备战`);
    } else {
      this.restartRequest = null;
      this.addLog(`${session.playerName} 拒绝了重开请求，继续对局`, undefined, "info");
      this.broadcastState();
    }
  }

  private resetToSetup(reason: string): void {
    this.archiveCurrentMatch("restarted");
    this.clearTimers();
    this.phase = "setup";
    this.subPhase = "awaiting_roll";
    this.pieces = [];
    this.tornados = [];
    this.tornadoTracker = { nextSpawnInRounds: null };
    this.activeColors = [];
    this.activeColorIdx = null;
    this.roundNumber = 1;
    this.lastRoll = null;
    this.consecutiveSixes = 0;
    this.legalMoves = [];
    this.winnerColor = null;
    this.rankings = [];
    this.gameStartedAt = null;
    this.notation = [];
    this.notationResetPending = true;
    this.pendingNotationAppends = [];
    this.logs = [];
    this.logsResetPending = true;
    this.pendingLogAppends = [];
    this.currentMatchId = null;
    this.currentMatchArchived = false;
    this.restartRequest = null;
    this.pendingTransition = null;
    this.pendingAnimBatchId = null;
    this.animAckTokens.clear();
    this.animHiddenAckTokens.clear();
    this.lastMovedPieceIdByColor.clear();

    for (const seat of this.seats) {
      seat.autoPlay = false;
      if (seat.mode === "human") {
        seat.ready = false;
      }
    }
    this.addLog(reason, undefined, "info");
    this.broadcastState();
  }
}
