import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { BOARD_NODES, ringIndexToRelStep } from "@shared/board";
import type {
  ActiveTornado,
  AiStyle,
  AnimationEvent,
  ColorIdx,
  GameEventsPayload,
  Piece,
  RulesChangedNotice,
  RulesConfig,
  SeatMode,
  TableState,
  WireTableState
} from "@shared/types";
import { soundEngine } from "../audio/soundEngine";

interface HydratedEventsPayload {
  batchId?: number;
  events: AnimationEvent[];
  state: TableState;
}

function hydrateWireState(wire: WireTableState, prev: TableState | null): TableState {
  const {
    presets: wirePresets,
    matchHistory: wireHistory,
    notation: wireNotation,
    notationAppend,
    logs: wireLogs,
    logsAppend,
    ...rest
  } = wire;

  const presets = wirePresets ?? prev?.presets ?? [];
  const matchHistory = wireHistory ?? prev?.matchHistory ?? [];

  let notation: TableState["notation"];
  if (wireNotation !== undefined) {
    notation = wireNotation;
  } else if (notationAppend && notationAppend.length > 0) {
    const base = prev?.notation ?? [];
    const lastSeq = base.length > 0 ? base[base.length - 1].seq : 0;
    const fresh = notationAppend.filter((e) => e.seq > lastSeq);
    const merged = fresh.length > 0 ? [...base, ...fresh] : base;
    notation = merged.length > 2000 ? merged.slice(merged.length - 2000) : merged;
  } else {
    notation = prev?.notation ?? [];
  }

  let logs: TableState["logs"];
  if (wireLogs !== undefined) {
    logs = wireLogs;
  } else if (logsAppend && logsAppend.length > 0) {
    const base = prev?.logs ?? [];
    const seen = new Set(base.map((l) => l.id));
    const fresh = logsAppend.filter((l) => !seen.has(l.id));
    const merged = fresh.length > 0 ? [...base, ...fresh] : base;
    logs = merged.length > 2000 ? merged.slice(merged.length - 2000) : merged;
  } else {
    logs = prev?.logs ?? [];
  }

  return {
    ...rest,
    presets,
    matchHistory,
    notation,
    logs
  };
}

export interface PieceVisualPose {
  x: number;
  y: number;
  angle: number;
  scale: number;
  elevated?: boolean;
  hidden?: boolean;
}

export interface VisualFxState {
  shockwaveNodeId: string | null;
  airCaptureNodeId: string | null;
  confettiNodeId: string | null;
  tornadoFlashRing: number | null;
  rollingDice: { colorIdx: ColorIdx; value: number } | null;
}

const EMPTY_FX: VisualFxState = {
  shockwaveNodeId: null,
  airCaptureNodeId: null,
  confettiNodeId: null,
  tornadoFlashRing: null,
  rollingDice: null
};

const TOKEN_STORAGE_KEY = "aero_player_token";
const NAME_STORAGE_KEY = "aero_player_name";

function safeReadStorage(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeWriteStorage(key: string, value: string): void {
  try {
    window.sessionStorage.setItem(key, value);
  } catch {
    // ignore
  }
}

function generateToken(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    // fallback below
  }
  return `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function getOrCreatePlayerToken(): string {
  const existing = safeReadStorage(TOKEN_STORAGE_KEY);
  if (existing && existing.length >= 4) return existing;
  const created = generateToken();
  safeWriteStorage(TOKEN_STORAGE_KEY, created);
  return created;
}

function getInitialPlayerName(): string {
  const existing = safeReadStorage(NAME_STORAGE_KEY);
  if (existing && existing.trim().length > 0) return existing.trim().slice(0, 16);
  const created = `飞行员${Math.floor(100 + Math.random() * 900)}`;
  safeWriteStorage(NAME_STORAGE_KEY, created);
  return created;
}

function getAnchor(nodeId: string): { x: number; y: number; angle: number } {
  const node = BOARD_NODES[nodeId];
  if (node) {
    return { x: node.anchor.x, y: node.anchor.y, angle: node.angle };
  }
  return { x: 500, y: 500, angle: 0 };
}

function calcAngle(dx: number, dy: number, fallback: number): number {
  if (Math.hypot(dx, dy) < 0.5) return fallback;
  return (Math.atan2(dy, dx) * 180) / Math.PI;
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function easeInOutQuad(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

function applyNodeToPiece(piece: Piece, nodeId: string): Piece {
  const node = BOARD_NODES[nodeId];
  if (!node) return piece;
  if (node.group === "hangar") {
    return { ...piece, state: "hangar", relStep: -2 };
  }
  if (node.group === "launch") {
    return { ...piece, state: "launch", relStep: 0 };
  }
  if (node.group === "ring" && typeof node.ringIndex === "number") {
    const rel = ringIndexToRelStep(piece.colorIdx, node.ringIndex);
    return {
      ...piece,
      state: "track",
      relStep: rel ?? piece.relStep
    };
  }
  if (node.group === "home" && typeof node.runwayIdx === "number") {
    return { ...piece, state: "home", relStep: 51 + node.runwayIdx };
  }
  if (node.group === "goal") {
    return { ...piece, state: "goal", relStep: 56 };
  }
  return piece;
}

function extractErrorMessage(payload: unknown): string {
  if (typeof payload === "string") return payload;
  if (payload && typeof payload === "object") {
    const obj = payload as { message?: unknown; error?: unknown };
    if (typeof obj.message === "string") return obj.message;
    if (typeof obj.error === "string") return obj.error;
  }
  return "操作失败，请稍后重试。";
}

function quadBezier(
  p0: { x: number; y: number },
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  t: number
): { x: number; y: number; dx: number; dy: number } {
  const mt = 1 - t;
  const x = mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x;
  const y = mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y;
  const dx = 2 * mt * (p1.x - p0.x) + 2 * t * (p2.x - p1.x);
  const dy = 2 * mt * (p1.y - p0.y) + 2 * t * (p2.y - p1.y);
  return { x, y, dx, dy };
}

export function useGameSocket() {
  const [playerToken] = useState<string>(() => getOrCreatePlayerToken());
  const [playerName, setPlayerNameState] = useState<string>(() => getInitialPlayerName());
  const [connected, setConnected] = useState(false);
  const [state, setState] = useState<TableState | null>(null);
  const [isAnimating, setIsAnimating] = useState(false);
  const [displayPieces, setDisplayPieces] = useState<Piece[]>([]);
  const [pieceOverrides, setPieceOverrides] = useState<Record<string, PieceVisualPose>>({});
  const [displayTornados, setDisplayTornados] = useState<ActiveTornado[]>([]);
  const [fx, setFx] = useState<VisualFxState>(EMPTY_FX);
  const [settledDice, setSettledDice] = useState<{ colorIdx: ColorIdx; value: number } | null>(null);
  const [rulesNotice, setRulesNotice] = useState<RulesChangedNotice | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const socketRef = useRef<Socket | null>(null);
  const latestStateRef = useRef<TableState | null>(null);
  const lastAcceptedSeqRef = useRef<number>(-1);
  const displayPiecesRef = useRef<Piece[]>([]);
  const displayTornadosRef = useRef<ActiveTornado[]>([]);
  const isAnimatingRef = useRef(false);
  const animQueueRef = useRef<HydratedEventsPayload[]>([]);
  const animRunIdRef = useRef(0);
  const noticeTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const nameRef = useRef(playerName);

  useEffect(() => {
    nameRef.current = playerName;
  }, [playerName]);

  const setDisplayPiecesSynced = useCallback((pieces: Piece[]) => {
    displayPiecesRef.current = pieces;
    setDisplayPieces(pieces);
  }, []);

  const setDisplayTornadosSynced = useCallback((tornados: ActiveTornado[]) => {
    displayTornadosRef.current = tornados;
    setDisplayTornados(tornados);
  }, []);

  const runAnimLoop = useCallback(
    (
      durationMs: number,
      runId: number,
      onFrame: (progress: number, elapsedMs: number) => void
    ): Promise<boolean> => {
      if (durationMs <= 0 || (typeof document !== "undefined" && document.hidden)) {
        onFrame(1, durationMs);
        return Promise.resolve(mountedRef.current && animRunIdRef.current === runId);
      }
      return new Promise((resolve) => {
        const start = performance.now();
        let finished = false;
        let rafId = 0;

        const finish = (ok: boolean) => {
          if (finished) return;
          finished = true;
          window.clearTimeout(timerId);
          window.cancelAnimationFrame(rafId);
          if (ok) onFrame(1, durationMs);
          resolve(ok);
        };

        const timerId = window.setTimeout(() => {
          finish(mountedRef.current && animRunIdRef.current === runId);
        }, durationMs + 100);

        const step = (now: number) => {
          if (finished) return;
          if (!mountedRef.current || animRunIdRef.current !== runId) {
            finish(false);
            return;
          }
          const elapsed = now - start;
          const p = Math.min(1, Math.max(0, elapsed / durationMs));
          onFrame(p, elapsed);
          if (p >= 1) {
            finish(true);
            return;
          }
          rafId = window.requestAnimationFrame(step);
        };
        rafId = window.requestAnimationFrame(step);
      });
    },
    []
  );

  const waitMs = useCallback(
    (ms: number, runId: number): Promise<boolean> => {
      return runAnimLoop(ms, runId, () => {});
    },
    [runAnimLoop]
  );

  const cancelAnimationsAndSnap = useCallback(
    (snapState: TableState | null) => {
      animRunIdRef.current += 1;
      animQueueRef.current = [];
      isAnimatingRef.current = false;
      setIsAnimating(false);
      setPieceOverrides({});
      setFx(EMPTY_FX);
      if (snapState) {
        setDisplayPiecesSynced(snapState.pieces);
        setDisplayTornadosSynced(snapState.tornados);
        if (snapState.phase === "setup") {
          setSettledDice(null);
        }
      }
    },
    [setDisplayPiecesSynced, setDisplayTornadosSynced]
  );

  const playEvent = useCallback(
    async (
      ev: AnimationEvent,
      runId: number,
      speed: number,
      workPiecesRef: { current: Piece[] },
      workTornadosRef: { current: ActiveTornado[] }
    ): Promise<boolean> => {
      const updateOverrides = (next: Record<string, PieceVisualPose>) => {
        if (!mountedRef.current || animRunIdRef.current !== runId) return;
        setPieceOverrides(next);
      };
      const patchFx = (patch: Partial<VisualFxState>) => {
        if (!mountedRef.current || animRunIdRef.current !== runId) return;
        setFx((prev) => ({ ...prev, ...patch }));
      };

      switch (ev.type) {
        case "ROLL_DICE": {
          soundEngine.play("dice");
          patchFx({ rollingDice: { colorIdx: ev.colorIdx, value: 1 + Math.floor(Math.random() * 6) } });
          const totalDur = Math.round(520 * speed);
          let lastFaceChange = -100;
          const ok = await runAnimLoop(totalDur, runId, (_p, elapsed) => {
            if (elapsed - lastFaceChange >= 72 * speed) {
              lastFaceChange = elapsed;
              const randFace = 1 + Math.floor(Math.random() * 6);
              patchFx({ rollingDice: { colorIdx: ev.colorIdx, value: randFace } });
            }
          });
          if (!ok) return false;
          patchFx({ rollingDice: { colorIdx: ev.colorIdx, value: ev.value } });
          setSettledDice({ colorIdx: ev.colorIdx, value: ev.value });
          return waitMs(Math.round(180 * speed), runId);
        }

        case "THREE_SIX_PENALTY": {
          const flyers =
            ev.returnedPieces && ev.returnedPieces.length > 0
              ? ev.returnedPieces
              : ev.returnedPieceId && ev.fromNodeId && ev.toNodeId
                ? [{ pieceId: ev.returnedPieceId, fromNodeId: ev.fromNodeId, toNodeId: ev.toNodeId }]
                : [];
          if (flyers.length > 0) {
            soundEngine.play("capture");
            const ok = await runAnimLoop(Math.round(480 * speed), runId, (p) => {
              const e = easeInOutQuad(p);
              const arc = Math.sin(p * Math.PI) * 58;
              const overrides: Record<string, PieceVisualPose> = {};
              for (const f of flyers) {
                const from = getAnchor(f.fromNodeId);
                const to = getAnchor(f.toNodeId);
                overrides[f.pieceId] = {
                  x: from.x + (to.x - from.x) * e,
                  y: from.y + (to.y - from.y) * e - arc,
                  angle: from.angle + p * 720,
                  scale: 1 + Math.sin(p * Math.PI) * 0.25,
                  elevated: true
                };
              }
              updateOverrides(overrides);
            });
            if (!ok) return false;
            const returnedIds = new Set(flyers.map((f) => f.pieceId));
            workPiecesRef.current = workPiecesRef.current.map((piece) =>
              returnedIds.has(piece.id) ? { ...piece, state: "hangar", relStep: -2 } : piece
            );
            setDisplayPiecesSynced(workPiecesRef.current);
            updateOverrides({});
            return true;
          }
          return waitMs(Math.round(320 * speed), runId);
        }

        case "TAKEOFF": {
          soundEngine.play("takeoff");
          const from = getAnchor(ev.fromNodeId);
          const to = getAnchor(ev.toNodeId);
          const heading = calcAngle(to.x - from.x, to.y - from.y, to.angle);
          const ok = await runAnimLoop(Math.round(320 * speed), runId, (p) => {
            const e = easeOutCubic(p);
            const arc = Math.sin(p * Math.PI) * 28;
            updateOverrides({
              [ev.pieceId]: {
                x: from.x + (to.x - from.x) * e,
                y: from.y + (to.y - from.y) * e - arc,
                angle: heading,
                scale: 1 + Math.sin(p * Math.PI) * 0.32,
                elevated: true
              }
            });
          });
          if (!ok) return false;
          workPiecesRef.current = workPiecesRef.current.map((piece) =>
            piece.id === ev.pieceId ? { ...piece, state: "launch", relStep: 0 } : piece
          );
          setDisplayPiecesSynced(workPiecesRef.current);
          updateOverrides({});
          return true;
        }

        case "STEP": {
          soundEngine.play("step", { stepIndex: ev.stepIndex });
          const from = getAnchor(ev.fromNodeId);
          const to = getAnchor(ev.toNodeId);
          const heading = calcAngle(to.x - from.x, to.y - from.y, to.angle);
          const ids = ev.pieceIds;
          const ok = await runAnimLoop(Math.round(180 * speed), runId, (p) => {
            const e = easeInOutQuad(p);
            const hop = Math.sin(p * Math.PI) * 18;
            const scale = 1 + Math.sin(p * Math.PI) * 0.18;
            const overrides: Record<string, PieceVisualPose> = {};
            ids.forEach((id, i) => {
              const stackOff = ids.length > 1 ? (i - (ids.length - 1) / 2) * 5 : 0;
              overrides[id] = {
                x: from.x + (to.x - from.x) * e + stackOff,
                y: from.y + (to.y - from.y) * e - hop + stackOff,
                angle: heading,
                scale,
                elevated: p > 0.08 && p < 0.92
              };
            });
            updateOverrides(overrides);
          });
          if (!ok) return false;
          const idSet = new Set(ids);
          workPiecesRef.current = workPiecesRef.current.map((piece) =>
            idSet.has(piece.id) ? applyNodeToPiece(piece, ev.toNodeId) : piece
          );
          setDisplayPiecesSynced(workPiecesRef.current);
          updateOverrides({});
          return true;
        }

        case "BOUNCE_STEP": {
          soundEngine.play("step", { stepIndex: 0 });
          const from = getAnchor(ev.fromNodeId);
          const to = getAnchor(ev.toNodeId);
          const heading = calcAngle(to.x - from.x, to.y - from.y, to.angle);
          const ids = ev.pieceIds;
          const ok = await runAnimLoop(Math.round(210 * speed), runId, (p) => {
            const e = easeOutCubic(p);
            const hop = Math.sin(p * Math.PI) * 24;
            const scale = 1 + Math.sin(p * Math.PI) * 0.22;
            const overrides: Record<string, PieceVisualPose> = {};
            ids.forEach((id, i) => {
              const stackOff = ids.length > 1 ? (i - (ids.length - 1) / 2) * 5 : 0;
              overrides[id] = {
                x: from.x + (to.x - from.x) * e + stackOff,
                y: from.y + (to.y - from.y) * e - hop + stackOff,
                angle: heading,
                scale,
                elevated: true
              };
            });
            updateOverrides(overrides);
          });
          if (!ok) return false;
          const idSet = new Set(ids);
          workPiecesRef.current = workPiecesRef.current.map((piece) =>
            idSet.has(piece.id) ? applyNodeToPiece(piece, ev.toNodeId) : piece
          );
          setDisplayPiecesSynced(workPiecesRef.current);
          updateOverrides({});
          return true;
        }

        case "JUMP": {
          soundEngine.play("jump");
          const from = getAnchor(ev.fromNodeId);
          const to = getAnchor(ev.toNodeId);
          const heading = calcAngle(to.x - from.x, to.y - from.y, to.angle);
          const ids = ev.pieceIds;
          const ok = await runAnimLoop(Math.round(360 * speed), runId, (p) => {
            const e = easeInOutQuad(p);
            const arc = Math.sin(p * Math.PI) * 52;
            const scale = 1 + Math.sin(p * Math.PI) * 0.36;
            const overrides: Record<string, PieceVisualPose> = {};
            ids.forEach((id, i) => {
              const stackOff = ids.length > 1 ? (i - (ids.length - 1) / 2) * 6 : 0;
              overrides[id] = {
                x: from.x + (to.x - from.x) * e + stackOff,
                y: from.y + (to.y - from.y) * e - arc + stackOff,
                angle: heading,
                scale,
                elevated: true
              };
            });
            updateOverrides(overrides);
          });
          if (!ok) return false;
          const idSet = new Set(ids);
          workPiecesRef.current = workPiecesRef.current.map((piece) =>
            idSet.has(piece.id) ? applyNodeToPiece(piece, ev.toNodeId) : piece
          );
          setDisplayPiecesSynced(workPiecesRef.current);
          updateOverrides({});
          return true;
        }

        case "FLY": {
          soundEngine.play("fly");
          const from = getAnchor(ev.fromNodeId);
          const cross = getAnchor(ev.crossNodeId);
          const to = getAnchor(ev.toNodeId);
          // Control point chosen so midpoint passes smoothly near/above crossNodeId
          const ctrl = {
            x: 2 * cross.x - 0.5 * (from.x + to.x),
            y: 2 * cross.y - 0.5 * (from.y + to.y)
          };
          const ids = ev.pieceIds;
          const ok = await runAnimLoop(Math.round(620 * speed), runId, (p) => {
            const e = easeInOutQuad(p);
            const pt = quadBezier(from, ctrl, to, e);
            const lift = Math.sin(p * Math.PI) * 34;
            const heading = calcAngle(pt.dx, pt.dy, to.angle);
            const scale = 1 + Math.sin(p * Math.PI) * 0.48;
            const overrides: Record<string, PieceVisualPose> = {};
            ids.forEach((id, i) => {
              const stackOff = ids.length > 1 ? (i - (ids.length - 1) / 2) * 6 : 0;
              overrides[id] = {
                x: pt.x + stackOff,
                y: pt.y - lift + stackOff,
                angle: heading,
                scale,
                elevated: true
              };
            });
            updateOverrides(overrides);
          });
          if (!ok) return false;
          const idSet = new Set(ids);
          workPiecesRef.current = workPiecesRef.current.map((piece) =>
            idSet.has(piece.id) ? applyNodeToPiece(piece, ev.toNodeId) : piece
          );
          setDisplayPiecesSynced(workPiecesRef.current);
          updateOverrides({});
          return true;
        }

        case "CAPTURE": {
          soundEngine.play("capture");
          patchFx({
            shockwaveNodeId: ev.fromNodeId,
            airCaptureNodeId: ev.isAirCapture ? ev.fromNodeId : null
          });
          const from = getAnchor(ev.fromNodeId);
          const flyers: Array<{ pieceId: string; toNodeId: string }> = ev.victimPieceIds.map(
            (id, i) => ({
              pieceId: id,
              toNodeId: ev.toNodeIds[i] ?? ev.toNodeIds[0] ?? ev.fromNodeId
            })
          );
          if (ev.mutual && ev.attackerReturned) {
            ev.attackerReturned.pieceIds.forEach((id, i) => {
              flyers.push({
                pieceId: id,
                toNodeId:
                  ev.attackerReturned!.toNodeIds[i] ??
                  ev.attackerReturned!.toNodeIds[0] ??
                  ev.fromNodeId
              });
            });
          }

          const ok = await runAnimLoop(Math.round(480 * speed), runId, (p) => {
            const e = easeInOutQuad(p);
            const overrides: Record<string, PieceVisualPose> = {};
            flyers.forEach(({ pieceId, toNodeId }) => {
              const to = getAnchor(toNodeId);
              const arc = Math.sin(p * Math.PI) * 72;
              overrides[pieceId] = {
                x: from.x + (to.x - from.x) * e,
                y: from.y + (to.y - from.y) * e - arc,
                angle: from.angle + p * 720,
                scale: 1 + Math.sin(p * Math.PI) * 0.28 - p * 0.12,
                elevated: true
              };
            });
            updateOverrides(overrides);
          });
          if (!ok) return false;
          const returnedIds = new Set(flyers.map((f) => f.pieceId));
          workPiecesRef.current = workPiecesRef.current.map((piece) =>
            returnedIds.has(piece.id) ? { ...piece, state: "hangar", relStep: -2 } : piece
          );
          setDisplayPiecesSynced(workPiecesRef.current);
          updateOverrides({});
          patchFx({ shockwaveNodeId: null, airCaptureNodeId: null });
          return true;
        }

        case "PIECE_GOAL": {
          soundEngine.play("piece_win");
          patchFx({ confettiNodeId: ev.nodeId });
          const target = getAnchor(ev.nodeId);
          const ids = ev.pieceIds;
          const ok = await runAnimLoop(Math.round(520 * speed), runId, (p) => {
            const bounce =
              p < 0.45
                ? 1 + (p / 0.45) * 0.48
                : p < 0.75
                  ? 1.48 - ((p - 0.45) / 0.3) * 0.56
                  : 0.92 + ((p - 0.75) / 0.25) * 0.08;
            const overrides: Record<string, PieceVisualPose> = {};
            ids.forEach((id, i) => {
              const off = ids.length > 1 ? (i - (ids.length - 1) / 2) * 8 : 0;
              overrides[id] = {
                x: target.x + off,
                y: target.y - Math.sin(p * Math.PI) * 20,
                angle: target.angle + Math.sin(p * Math.PI * 2) * 18,
                scale: bounce,
                elevated: true
              };
            });
            updateOverrides(overrides);
          });
          if (!ok) return false;
          const idSet = new Set(ids);
          workPiecesRef.current = workPiecesRef.current.map((piece) =>
            idSet.has(piece.id) ? { ...piece, state: "goal", relStep: 56 } : piece
          );
          setDisplayPiecesSynced(workPiecesRef.current);
          updateOverrides({});
          patchFx({ confettiNodeId: null });
          return true;
        }

        case "TORNADO_SPAWN": {
          soundEngine.play("tornado_spawn");
          workTornadosRef.current = [
            ...workTornadosRef.current.filter((t) => t.id !== ev.tornado.id),
            ev.tornado
          ];
          setDisplayTornadosSynced(workTornadosRef.current);
          patchFx({ tornadoFlashRing: ev.tornado.ringIndex });
          const ok = await waitMs(Math.round(380 * speed), runId);
          if (!ok) return false;
          patchFx({ tornadoFlashRing: null });
          return true;
        }

        case "TORNADO_EXPIRE": {
          soundEngine.play("tornado_expire");
          patchFx({ tornadoFlashRing: ev.ringIndex });
          workTornadosRef.current = workTornadosRef.current.filter(
            (t) => t.id !== ev.tornadoId
          );
          setDisplayTornadosSynced(workTornadosRef.current);
          const ok = await waitMs(Math.round(300 * speed), runId);
          if (!ok) return false;
          patchFx({ tornadoFlashRing: null });
          return true;
        }

        case "TORNADO_DRIFT": {
          workTornadosRef.current = workTornadosRef.current.map((t) =>
            t.id === ev.tornadoId ? { ...t, ringIndex: ev.toRingIndex } : t
          );
          setDisplayTornadosSynced(workTornadosRef.current);
          patchFx({ tornadoFlashRing: ev.toRingIndex });
          const ok = await waitMs(Math.round(280 * speed), runId);
          if (!ok) return false;
          patchFx({ tornadoFlashRing: null });
          return true;
        }

        case "TORNADO_TRIGGER": {
          soundEngine.play("tornado_hit");
          patchFx({ tornadoFlashRing: ev.ringIndex });
          const center = getAnchor(`ring_${ev.ringIndex}`);
          const ok = await runAnimLoop(Math.round(660 * speed), runId, (p) => {
            const overrides: Record<string, PieceVisualPose> = {};
            ev.moves.forEach((m, idx) => {
              const from = getAnchor(m.fromNodeId);
              const to = getAnchor(m.toNodeId);
              if (p < 0.36) {
                const sp = p / 0.36;
                const theta = sp * Math.PI * 3.5 + idx * 1.4;
                const radius = (1 - sp) * 26 + 8;
                overrides[m.pieceId] = {
                  x: center.x + Math.cos(theta) * radius,
                  y: center.y + Math.sin(theta) * radius - sp * 32,
                  angle: (theta * 180) / Math.PI + 90,
                  scale: 1 + sp * 0.25,
                  elevated: true
                };
              } else {
                const fp = (p - 0.36) / 0.64;
                const fe = easeInOutQuad(fp);
                const startX = center.x + (from.x - center.x) * 0.05;
                const startY = center.y + (from.y - center.y) * 0.05;
                const arc = Math.sin(fp * Math.PI) * 68;
                overrides[m.pieceId] = {
                  x: startX + (to.x - startX) * fe,
                  y: startY + (to.y - startY) * fe - arc - (1 - fp) * 32,
                  angle: fp * 900 + idx * 90,
                  scale: 1.25 - fp * 0.25,
                  elevated: true
                };
              }
            });
            updateOverrides(overrides);
          });
          if (!ok) return false;
          const moveMap = new Map(ev.moves.map((m) => [m.pieceId, m]));
          workPiecesRef.current = workPiecesRef.current.map((piece) => {
            const mv = moveMap.get(piece.id);
            if (!mv) return piece;
            return { ...piece, state: mv.newState, relStep: mv.newRelStep };
          });
          setDisplayPiecesSynced(workPiecesRef.current);
          if (ev.consumed) {
            workTornadosRef.current = workTornadosRef.current.filter(
              (t) => t.id !== ev.tornadoId
            );
            setDisplayTornadosSynced(workTornadosRef.current);
          }
          updateOverrides({});
          patchFx({ tornadoFlashRing: null });
          return true;
        }

        case "TURN_CHANGE": {
          patchFx({ rollingDice: null });
          return waitMs(Math.round(120 * speed), runId);
        }

        case "PLAYER_FINISH": {
          soundEngine.play("game_win");
          patchFx({ confettiNodeId: `goal_${ev.colorIdx}` });
          const ok = await waitMs(Math.round(700 * speed), runId);
          if (!ok) return false;
          patchFx({ confettiNodeId: null });
          return true;
        }

        case "GAME_WIN": {
          soundEngine.play("game_win");
          patchFx({ confettiNodeId: `goal_${ev.colorIdx}` });
          const ok = await waitMs(Math.round(950 * speed), runId);
          if (!ok) return false;
          patchFx({ confettiNodeId: null });
          return true;
        }
      }
    },
    [runAnimLoop, setDisplayPiecesSynced, setDisplayTornadosSynced, waitMs]
  );

  const acceptLatestState = useCallback((wire: WireTableState): TableState => {
    const cur = latestStateRef.current;
    if (wire.seq === undefined || wire.seq >= lastAcceptedSeqRef.current) {
      if (wire.seq !== undefined) {
        lastAcceptedSeqRef.current = wire.seq;
      }
      const hydrated = hydrateWireState(wire, cur);
      latestStateRef.current = hydrated;
      return hydrated;
    }
    return cur ?? hydrateWireState(wire, null);
  }, []);

  const drainQueue = useCallback(async () => {
    if (isAnimatingRef.current) return;
    if (animQueueRef.current.length === 0) return;

    const runId = ++animRunIdRef.current;
    isAnimatingRef.current = true;
    setIsAnimating(true);

    const workPiecesRef = { current: displayPiecesRef.current.map((p) => ({ ...p })) };
    const workTornadosRef = { current: displayTornadosRef.current.map((t) => ({ ...t })) };

    while (animQueueRef.current.length > 0) {
      if (!mountedRef.current || animRunIdRef.current !== runId) return;
      const batch = animQueueRef.current.shift()!;
      const batchStartedHidden = typeof document !== "undefined" && document.hidden;

      if (workPiecesRef.current.length === 0) {
        workPiecesRef.current = batch.state.pieces.map((p) => ({ ...p }));
        setDisplayPiecesSynced(workPiecesRef.current);
      }

      const speed = batch.state.rules.animationSpeed === "fast" ? 0.55 : 1;

      for (const ev of batch.events) {
        const ok = await playEvent(ev, runId, speed, workPiecesRef, workTornadosRef);
        if (!ok) return;
      }

      // Snap to authoritative state & snapshot ONLY after animations finish (prevents spoiler flash)
      setState(batch.state);
      workPiecesRef.current = batch.state.pieces.map((p) => ({ ...p }));
      workTornadosRef.current = batch.state.tornados.map((t) => ({ ...t }));
      setDisplayPiecesSynced(workPiecesRef.current);
      setDisplayTornadosSynced(workTornadosRef.current);
      setPieceOverrides({});
      setFx(EMPTY_FX);

      if (batch.batchId !== undefined) {
        socketRef.current?.emit("anim:done", {
          batchId: batch.batchId,
          hidden: batchStartedHidden || (typeof document !== "undefined" && document.hidden)
        });
      }
    }

    if (mountedRef.current && animRunIdRef.current === runId) {
      const authoritative = latestStateRef.current;
      if (authoritative) {
        setState(authoritative);
        setDisplayPiecesSynced(authoritative.pieces);
        setDisplayTornadosSynced(authoritative.tornados);
      }
      setPieceOverrides({});
      setFx(EMPTY_FX);
      isAnimatingRef.current = false;
      setIsAnimating(false);
    }
  }, [playEvent, setDisplayPiecesSynced, setDisplayTornadosSynced]);

  useEffect(() => {
    mountedRef.current = true;
    const socket = io({
      auth: {
        playerToken,
        playerName: nameRef.current
      },
      reconnection: true,
      reconnectionDelay: 500,
      reconnectionDelayMax: 3000
    });
    socketRef.current = socket;

    const onConnect = () => {
      if (!mountedRef.current) return;
      // Reset monotonic seq on reconnect so a server restart never causes fresh states to be dropped as stale
      lastAcceptedSeqRef.current = -1;
      latestStateRef.current = null;
      if (isAnimatingRef.current) {
        cancelAnimationsAndSnap(null);
      }
      setConnected(true);
    };

    const onDisconnect = () => {
      if (!mountedRef.current) return;
      setConnected(false);
    };

    const onTableState = (next: WireTableState) => {
      if (!mountedRef.current) return;
      const latest = acceptLatestState(next);

      if (latest.phase === "setup") {
        setSettledDice(null);
      }
      if (latest.phase === "setup" && isAnimatingRef.current) {
        setState(latest);
        cancelAnimationsAndSnap(latest);
        return;
      }

      if (!isAnimatingRef.current) {
        setState(latest);
        setDisplayPiecesSynced(latest.pieces);
        setDisplayTornadosSynced(latest.tornados);
      }
    };

    const onGameEvents = (payload: GameEventsPayload) => {
      if (!mountedRef.current) return;
      if (!payload || !Array.isArray(payload.events)) {
        if (payload?.state) onTableState(payload.state);
        return;
      }
      const hydrated = acceptLatestState(payload.state);
      if (payload.events.length === 0) {
        if (!isAnimatingRef.current) {
          const latest = latestStateRef.current ?? hydrated;
          setState(latest);
          setDisplayPiecesSynced(latest.pieces);
          setDisplayTornadosSynced(latest.tornados);
        }
        if (payload.batchId !== undefined) {
          socket.emit("anim:done", { batchId: payload.batchId });
        }
        return;
      }
      animQueueRef.current.push({
        batchId: payload.batchId,
        events: payload.events,
        state: hydrated
      });
      void drainQueue();
    };

    const onRulesChanged = (notice: RulesChangedNotice) => {
      if (!mountedRef.current) return;
      setRulesNotice(notice);
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
      noticeTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) setRulesNotice(null);
      }, 5000);
    };

    const onTableError = (err: unknown) => {
      if (!mountedRef.current) return;
      setErrorMsg(extractErrorMessage(err));
    };

    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    socket.on("table:state", onTableState);
    socket.on("game:events", onGameEvents);
    socket.on("rules:changed", onRulesChanged);
    socket.on("table:error", onTableError);

    return () => {
      mountedRef.current = false;
      animRunIdRef.current += 1;
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
      socket.off("table:state", onTableState);
      socket.off("game:events", onGameEvents);
      socket.off("rules:changed", onRulesChanged);
      socket.off("table:error", onTableError);
      socket.disconnect();
      socketRef.current = null;
    };
  }, [
    cancelAnimationsAndSnap,
    drainQueue,
    playerToken,
    setDisplayPiecesSynced,
    setDisplayTornadosSynced
  ]);

  const setPlayerName = useCallback(
    (name: string) => {
      const cleaned = name.trim().slice(0, 16) || "飞行员";
      setPlayerNameState(cleaned);
      safeWriteStorage(NAME_STORAGE_KEY, cleaned);
      const sock = socketRef.current;
      if (sock) {
        sock.auth = { playerToken, playerName: cleaned };
        sock.emit("player:rename", { name: cleaned });
      }
    },
    [playerToken]
  );

  const clearError = useCallback(() => {
    setErrorMsg(null);
  }, []);

  const actions = useMemo(() => {
    const emit = (event: string, payload?: unknown) => {
      soundEngine.unlock();
      if (payload === undefined) {
        socketRef.current?.emit(event);
      } else {
        socketRef.current?.emit(event, payload);
      }
    };

    return {
      claimSeat: (colorIdx: ColorIdx) => emit("seat:claim", { colorIdx }),
      releaseSeat: (colorIdx: ColorIdx) => emit("seat:release", { colorIdx }),
      setSeatMode: (colorIdx: ColorIdx, mode: SeatMode) =>
        emit("seat:setMode", { colorIdx, mode }),
      takeoverSeat: (colorIdx: ColorIdx) => emit("seat:takeover", { colorIdx }),
      setAutoPlay: (autoPlay: boolean, colorIdx?: ColorIdx) =>
        emit("seat:setAutoPlay", colorIdx !== undefined ? { colorIdx, autoPlay } : { autoPlay }),
      setSeatAiConfig: (colorIdx: ColorIdx, config: { aiStrength?: number; aiStyle?: AiStyle }) =>
        emit("seat:setAiConfig", { colorIdx, ...config }),
      setReady: (ready: boolean) => emit("seat:ready", { ready }),
      updateRules: (rules: RulesConfig, summary?: string) =>
        emit("rules:update", summary ? { rules, summary } : { rules }),
      applyPreset: (name: string) => emit("rules:applyPreset", { name }),
      savePreset: (name: string, description?: string) =>
        emit("rules:savePreset", description ? { name, description } : { name }),
      deletePreset: (name: string) => emit("rules:deletePreset", { name }),
      startGame: () => emit("game:start"),
      rollDice: () => emit("game:roll"),
      chooseMove: (moveId: string) => emit("game:move", { moveId }),
      requestRestart: () => emit("game:requestRestart"),
      respondRestart: (accept: boolean) => emit("game:respondRestart", { accept })
    };
  }, []);

  return {
    connected,
    playerToken,
    playerName,
    setPlayerName,
    state,
    isAnimating,
    displayPieces,
    pieceOverrides,
    displayTornados,
    fx,
    settledDice,
    rulesNotice,
    errorMsg,
    clearError,
    actions
  };
}
