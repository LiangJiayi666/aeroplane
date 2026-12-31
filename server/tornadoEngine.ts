import { randomInt } from "node:crypto";
import {
  getPieceNodeId,
  getValidRingIndicesForColor,
  isSpecialRingIndex,
  relStepToNodeId,
  relStepToRingIndex,
  ringIndexToRelStep
} from "../shared/board.js";
import type {
  ActiveTornado,
  AnimationEvent,
  ColorIdx,
  Piece,
  PieceState,
  RulesConfig,
  TornadoConfig
} from "../shared/types.js";

export type RngFn = () => number;

export interface TornadoSpawnTracker {
  nextSpawnInRounds: number | null;
}

export type LandingCaptureHook = (
  movedPieces: Piece[],
  allPieces: Piece[],
  rules: RulesConfig
) => AnimationEvent[];

let tornadoSeq = 1;

function nextTornadoId(): string {
  return `tornado_${Date.now().toString(36)}_${tornadoSeq++}`;
}

function randInt(min: number, max: number, rng?: RngFn): number {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  if (!rng) return randomInt(lo, hi + 1);
  return lo + Math.floor(rng() * (hi - lo + 1));
}

function pickIndex(length: number, rng?: RngFn): number {
  if (!rng) return randomInt(0, length);
  return Math.floor(rng() * length);
}

function coinFlip(rng?: RngFn): boolean {
  if (!rng) return randomInt(0, 2) === 0;
  return rng() < 0.5;
}

function rollProbability(percent: number, rng?: RngFn): boolean {
  if (percent <= 0) return false;
  if (percent >= 100) return true;
  if (!rng) return randomInt(0, 100) < percent;
  return rng() * 100 < percent;
}

function getDuration(cfg: TornadoConfig, rng?: RngFn): number | null {
  if (cfg.durationMode === "permanent") return null;
  if (cfg.durationMode === "fixed") return Math.max(1, cfg.durationMin);
  return randInt(Math.max(1, cfg.durationMin), Math.max(1, cfg.durationMax), rng);
}

function getNextSpawnCountdown(cfg: TornadoConfig, rng?: RngFn): number | null {
  if (!cfg.enabled) return null;
  if (cfg.spawnMode === "fixed_rounds") return Math.max(1, cfg.spawnIntervalMin);
  if (cfg.spawnMode === "random_range") {
    return randInt(Math.max(1, cfg.spawnIntervalMin), Math.max(1, cfg.spawnIntervalMax), rng);
  }
  return null;
}

function getOccupiedRingSet(pieces: Piece[]): Set<number> {
  const set = new Set<number>();
  for (const p of pieces) {
    if (p.state === "track") {
      set.add(relStepToRingIndex(p.colorIdx, p.relStep));
    }
  }
  return set;
}

function pickSpawnRingIndex(
  cfg: TornadoConfig,
  existingTornados: ActiveTornado[],
  pieces: Piece[],
  rng?: RngFn
): number | null {
  const used = new Set(existingTornados.map((t) => t.ringIndex));
  const occupied = getOccupiedRingSet(pieces);
  const candidates: number[] = [];

  for (let ri = 0; ri < 52; ri++) {
    if (used.has(ri)) continue;
    if (cfg.avoidSpecialTiles && isSpecialRingIndex(ri)) continue;
    if (!cfg.allowSpawnOnOccupied && occupied.has(ri)) continue;
    candidates.push(ri);
  }

  if (candidates.length === 0) return null;
  return candidates[pickIndex(candidates.length, rng)];
}

export function initGameTornados(
  cfg: TornadoConfig,
  pieces: Piece[],
  rng?: RngFn
): { tornados: ActiveTornado[]; events: AnimationEvent[]; tracker: TornadoSpawnTracker } {
  const tornados: ActiveTornado[] = [];
  const events: AnimationEvent[] = [];

  if (!cfg.enabled) {
    return {
      tornados,
      events,
      tracker: { nextSpawnInRounds: null }
    };
  }

  // Spawn initialCount random tornados up to maxActive
  const toSpawn = Math.max(0, Math.min(cfg.initialCount, cfg.maxActive));
  for (let i = 0; i < toSpawn; i++) {
    const ri = pickSpawnRingIndex(cfg, tornados, pieces, rng);
    if (ri === null) break;
    const tornado: ActiveTornado = {
      id: nextTornadoId(),
      ringIndex: ri,
      remainingRounds: getDuration(cfg, rng),
      source: "initial"
    };
    tornados.push(tornado);
    events.push({ type: "TORNADO_SPAWN", tornado: { ...tornado } });
  }

  return {
    tornados,
    events,
    tracker: { nextSpawnInRounds: getNextSpawnCountdown(cfg, rng) }
  };
}

function getPiecesOnRing(pieces: Piece[], ringIndex: number): Piece[] {
  return pieces.filter(
    (p) => p.state === "track" && relStepToRingIndex(p.colorIdx, p.relStep) === ringIndex
  );
}

function computeDestinationForPiece(
  piece: Piece,
  effect: TornadoConfig["effect"],
  cfg: TornadoConfig,
  currentRingIndex: number,
  rng?: RngFn,
  forcedRingIndex?: number,
  forcedRetreat?: number
): { newState: PieceState; newRelStep: number; toNodeId: string } {
  if (effect === "back_to_hangar") {
    return {
      newState: "hangar",
      newRelStep: -2,
      toNodeId: relStepToNodeId(piece.colorIdx, piece.pieceIndex, -2)
    };
  }

  if (effect === "retreat_range") {
    const retreat =
      forcedRetreat !== undefined
        ? forcedRetreat
        : randInt(Math.max(1, cfg.retreatMin), Math.max(1, cfg.retreatMax), rng);
    const nextRel = Math.max(0, piece.relStep - retreat);
    const nextState: PieceState = nextRel === 0 ? "launch" : "track";
    return {
      newState: nextState,
      newRelStep: nextRel,
      toNodeId: relStepToNodeId(piece.colorIdx, piece.pieceIndex, nextRel)
    };
  }

  // effect === "random_ring"
  let targetRing: number;
  if (
    forcedRingIndex !== undefined &&
    forcedRingIndex !== currentRingIndex &&
    ringIndexToRelStep(piece.colorIdx, forcedRingIndex) !== null
  ) {
    targetRing = forcedRingIndex;
  } else {
    const valid = getValidRingIndicesForColor(piece.colorIdx).filter(
      (ri) => ri !== currentRingIndex
    );
    targetRing = valid[pickIndex(valid.length, rng)];
  }
  const rel = ringIndexToRelStep(piece.colorIdx, targetRing)!;
  return {
    newState: "track",
    newRelStep: rel,
    toNodeId: relStepToNodeId(piece.colorIdx, piece.pieceIndex, rel)
  };
}

export function resolveTornadoTrigger(
  tornado: ActiveTornado,
  triggeringPieces: Piece[],
  allPieces: Piece[],
  tornados: ActiveTornado[],
  rules: RulesConfig,
  rng?: RngFn,
  chainDepth = 0,
  onLandingCapture?: LandingCaptureHook
): AnimationEvent[] {
  const events: AnimationEvent[] = [];
  const cfg = rules.tornado;
  if (triggeringPieces.length === 0) return events;

  // Determine affected pieces according to stackReaction
  const affected =
    triggeringPieces.length > 1 && cfg.stackReaction === "peel_one"
      ? [triggeringPieces[triggeringPieces.length - 1]]
      : [...triggeringPieces];

  // Ensure tornado is still present (could have been consumed in an earlier chain)
  const tornadoIdx = tornados.findIndex((t) => t.id === tornado.id);
  const consumed = cfg.consumeOnTrigger && tornadoIdx >= 0;
  if (consumed) {
    tornados.splice(tornadoIdx, 1);
  }

  let sharedRingIndex: number | undefined;
  let sharedRetreat: number | undefined;

  if (affected.length > 1 && cfg.stackReaction === "move_together") {
    if (cfg.effect === "random_ring") {
      // Intersect valid ring indices across all affected pieces' colors
      const colors = Array.from(new Set(affected.map((p) => p.colorIdx)));
      let pool = getValidRingIndicesForColor(colors[0]).filter((ri) => ri !== tornado.ringIndex);
      for (let i = 1; i < colors.length; i++) {
        const validSet = new Set(getValidRingIndicesForColor(colors[i]));
        pool = pool.filter((ri) => validSet.has(ri));
      }
      if (pool.length > 0) {
        sharedRingIndex = pool[pickIndex(pool.length, rng)];
      }
    } else if (cfg.effect === "retreat_range") {
      sharedRetreat = randInt(Math.max(1, cfg.retreatMin), Math.max(1, cfg.retreatMax), rng);
    }
  }

  const moves: Array<{
    pieceId: string;
    colorIdx: ColorIdx;
    fromNodeId: string;
    toNodeId: string;
    newState: PieceState;
    newRelStep: number;
  }> = [];

  for (const p of affected) {
    const fromNodeId = getPieceNodeId(p);
    const dest = computeDestinationForPiece(
      p,
      cfg.effect,
      cfg,
      tornado.ringIndex,
      rng,
      sharedRingIndex,
      sharedRetreat
    );
    p.state = dest.newState;
    p.relStep = dest.newRelStep;
    moves.push({
      pieceId: p.id,
      colorIdx: p.colorIdx,
      fromNodeId,
      toNodeId: dest.toNodeId,
      newState: dest.newState,
      newRelStep: dest.newRelStep
    });
  }

  events.push({
    type: "TORNADO_TRIGGER",
    tornadoId: tornado.id,
    ringIndex: tornado.ringIndex,
    consumed,
    effect: cfg.effect,
    moves
  });

  if (!cfg.triggerLandingEffects) {
    return events;
  }

  // Group moved pieces that landed on the outer ring by (ringIndex, colorIdx)
  const landingGroups = new Map<string, { ringIndex: number; pieces: Piece[] }>();
  for (const m of moves) {
    const piece = allPieces.find((p) => p.id === m.pieceId);
    if (!piece || piece.state !== "track") continue;
    const ri = relStepToRingIndex(piece.colorIdx, piece.relStep);
    const key = `${ri}:${piece.colorIdx}`;
    const existing = landingGroups.get(key);
    if (existing) {
      existing.pieces.push(piece);
    } else {
      landingGroups.set(key, { ringIndex: ri, pieces: [piece] });
    }
  }

  for (const group of landingGroups.values()) {
    const alivePieces = group.pieces.filter((p) => p.state === "track");
    if (alivePieces.length === 0) continue;

    if (onLandingCapture) {
      const capEvents = onLandingCapture(alivePieces, allPieces, rules);
      events.push(...capEvents);
    }

    // Check chained tornado trigger (capped at chainDepth < 3)
    if (chainDepth < 3) {
      const surviving = alivePieces.filter(
        (p) => p.state === "track" && relStepToRingIndex(p.colorIdx, p.relStep) === group.ringIndex
      );
      if (surviving.length === 0) continue;
      const nextTornado = tornados.find((t) => t.ringIndex === group.ringIndex);
      if (nextTornado) {
        const chainEvents = resolveTornadoTrigger(
          nextTornado,
          surviving,
          allPieces,
          tornados,
          rules,
          rng,
          chainDepth + 1,
          onLandingCapture
        );
        events.push(...chainEvents);
      }
    }
  }

  return events;
}

export function onRoundAdvance(
  rules: RulesConfig,
  tornados: ActiveTornado[],
  pieces: Piece[],
  tracker: TornadoSpawnTracker,
  rng?: RngFn,
  onLandingCapture?: LandingCaptureHook
): { tornados: ActiveTornado[]; events: AnimationEvent[]; tracker: TornadoSpawnTracker } {
  const cfg = rules.tornado;
  const events: AnimationEvent[] = [];
  const nextTracker: TornadoSpawnTracker = { nextSpawnInRounds: tracker.nextSpawnInRounds };

  if (!cfg.enabled) {
    return { tornados, events, tracker: nextTracker };
  }

  // 1. Countdown & expire
  for (let i = tornados.length - 1; i >= 0; i--) {
    const t = tornados[i];
    if (t.remainingRounds === null) continue;
    t.remainingRounds -= 1;
    if (t.remainingRounds <= 0) {
      tornados.splice(i, 1);
      events.push({
        type: "TORNADO_EXPIRE",
        tornadoId: t.id,
        ringIndex: t.ringIndex
      });
    }
  }

  // 2. Drift existing tornados
  if (cfg.driftPerRound > 0) {
    const occupied = getOccupiedRingSet(pieces);
    for (const t of [...tornados]) {
      const stillAlive = tornados.find((item) => item.id === t.id);
      if (!stillAlive) continue;

      const deltaMag = randInt(1, cfg.driftPerRound, rng);
      const dir = coinFlip(rng) ? -1 : 1;
      const usedSet = new Set(tornados.map((item) => item.ringIndex));
      let chosenRing: number | null = null;

      // Try primary direction first, then opposite direction
      for (const sign of [dir, -dir]) {
        const candidate = (t.ringIndex + sign * deltaMag + 52) % 52;
        if (usedSet.has(candidate)) continue;
        if (cfg.avoidSpecialTiles && isSpecialRingIndex(candidate)) continue;
        if (!cfg.allowSpawnOnOccupied && occupied.has(candidate)) continue;
        chosenRing = candidate;
        break;
      }

      if (chosenRing !== null && chosenRing !== t.ringIndex) {
        const fromRingIndex = t.ringIndex;
        t.ringIndex = chosenRing;
        events.push({
          type: "TORNADO_DRIFT",
          tornadoId: t.id,
          fromRingIndex,
          toRingIndex: chosenRing
        });

        // If drifted onto an occupied tile when allowSpawnOnOccupied is true, immediately blow
        if (cfg.allowSpawnOnOccupied) {
          const victims = getPiecesOnRing(pieces, chosenRing);
          if (victims.length > 0) {
            const byColor = new Map<ColorIdx, Piece[]>();
            for (const v of victims) {
              const list = byColor.get(v.colorIdx) ?? [];
              list.push(v);
              byColor.set(v.colorIdx, list);
            }
            for (const group of byColor.values()) {
              const activeNow = tornados.find((item) => item.id === t.id);
              if (!activeNow) break;
              events.push(
                ...resolveTornadoTrigger(
                  activeNow,
                  group,
                  pieces,
                  tornados,
                  rules,
                  rng,
                  0,
                  onLandingCapture
                )
              );
            }
          }
        }
      }
    }
  }

  // 3. Spawn new tornado if below maxActive
  if (tornados.length < cfg.maxActive) {
    let shouldSpawn = false;
    if (cfg.spawnMode === "fixed_rounds" || cfg.spawnMode === "random_range") {
      const cur =
        nextTracker.nextSpawnInRounds === null
          ? getNextSpawnCountdown(cfg, rng)!
          : nextTracker.nextSpawnInRounds - 1;
      if (cur <= 0) {
        shouldSpawn = true;
        nextTracker.nextSpawnInRounds = getNextSpawnCountdown(cfg, rng);
      } else {
        nextTracker.nextSpawnInRounds = cur;
      }
    } else if (cfg.spawnMode === "probability") {
      shouldSpawn = rollProbability(cfg.spawnProbability, rng);
    }

    if (shouldSpawn) {
      const ri = pickSpawnRingIndex(cfg, tornados, pieces, rng);
      if (ri !== null) {
        const spawned: ActiveTornado = {
          id: nextTornadoId(),
          ringIndex: ri,
          remainingRounds: getDuration(cfg, rng),
          source: "dynamic"
        };
        tornados.push(spawned);
        events.push({ type: "TORNADO_SPAWN", tornado: { ...spawned } });

        // Immediate blow if allowSpawnOnOccupied landed on occupied tile
        if (cfg.allowSpawnOnOccupied) {
          const victims = getPiecesOnRing(pieces, ri);
          if (victims.length > 0) {
            const byColor = new Map<ColorIdx, Piece[]>();
            for (const v of victims) {
              const list = byColor.get(v.colorIdx) ?? [];
              list.push(v);
              byColor.set(v.colorIdx, list);
            }
            for (const group of byColor.values()) {
              const activeNow = tornados.find((item) => item.id === spawned.id);
              if (!activeNow) break;
              events.push(
                ...resolveTornadoTrigger(
                  activeNow,
                  group,
                  pieces,
                  tornados,
                  rules,
                  rng,
                  0,
                  onLandingCapture
                )
              );
            }
          }
        }
      }
    }
  }

  return { tornados, events, tracker: nextTracker };
}
