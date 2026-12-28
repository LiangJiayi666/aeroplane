import {
  COLOR_METAS,
  getFlightShortcut,
  getPieceNodeId,
  isOwnColorRingStep,
  relStepToNodeId,
  relStepToRingIndex
} from "../shared/board.js";
import type {
  ActiveTornado,
  AnimationEvent,
  ColorIdx,
  LegalMoveOption,
  MoveKind,
  Piece,
  RulesConfig
} from "../shared/types.js";
import {
  chooseMasterAiMove,
  type AiMoveContext
} from "./aiEngine.js";
import { resolveTornadoTrigger, type RngFn } from "./tornadoEngine.js";

export { chooseMasterAiMove, type AiMoveContext };

export function clonePieces(pieces: Piece[]): Piece[] {
  return pieces.map((p) => ({ ...p }));
}

export function cloneTornados(tornados: ActiveTornado[]): ActiveTornado[] {
  return tornados.map((t) => ({ ...t }));
}

export function createInitialPieces(rules: RulesConfig, activeColors: ColorIdx[]): Piece[] {
  const pieces: Piece[] = [];
  for (const colorIdx of activeColors) {
    const meta = COLOR_METAS[colorIdx];
    for (let i = 0; i < 4; i++) {
      const startOnLaunch = i < rules.startingOnLaunch;
      pieces.push({
        id: `${meta.key}_${i}`,
        colorIdx,
        pieceIndex: i,
        state: startOnLaunch ? "launch" : "hangar",
        relStep: startOnLaunch ? 0 : -2
      });
    }
  }
  return pieces;
}

function sendPiecesToHangar(victims: Piece[]): string[] {
  const toNodeIds: string[] = [];
  for (const v of victims) {
    v.state = "hangar";
    v.relStep = -2;
    toNodeIds.push(relStepToNodeId(v.colorIdx, v.pieceIndex, -2));
  }
  return toNodeIds;
}

/**
 * Resolve combat on a shared outer ring tile.
 * Guarantees the strict invariant: after combat, two enemy colors NEVER coexist on the same ring tile.
 */
export function resolveCombatOnTrack(
  movingPieces: Piece[],
  allPieces: Piece[],
  rules: RulesConfig
): { events: AnimationEvent[]; attackerSurvived: boolean } {
  const events: AnimationEvent[] = [];
  const aliveAttackers = movingPieces.filter((p) => p.state === "track");
  if (aliveAttackers.length === 0) {
    return { events, attackerSurvived: false };
  }

  const attackerColor = aliveAttackers[0].colorIdx;
  const ringIndex = relStepToRingIndex(attackerColor, aliveAttackers[0].relStep);
  const fromNodeId = `ring_${ringIndex}`;

  const enemyGroups = new Map<ColorIdx, Piece[]>();
  for (const p of allPieces) {
    if (p.state !== "track" || p.colorIdx === attackerColor) continue;
    if (relStepToRingIndex(p.colorIdx, p.relStep) !== ringIndex) continue;
    const list = enemyGroups.get(p.colorIdx) ?? [];
    list.push(p);
    enemyGroups.set(p.colorIdx, list);
  }

  if (enemyGroups.size === 0) {
    return { events, attackerSurvived: true };
  }

  let attackerSurvived = true;

  for (const [victimColor, defenders] of enemyGroups.entries()) {
    const currentAttackers = aliveAttackers.filter((p) => p.state === "track");
    if (currentAttackers.length === 0) {
      attackerSurvived = false;
      break;
    }

    const attCount = currentAttackers.length;
    const defCount = defenders.length;

    if (!rules.stackEnabled || rules.stackCombat === "attacker_wins_all" || defenders.length === 1) {
      const victimIds = defenders.map((d) => d.id);
      const toNodeIds = sendPiecesToHangar(defenders);
      events.push({
        type: "CAPTURE",
        attackerColor,
        victimColor,
        victimPieceIds: victimIds,
        fromNodeId,
        toNodeIds,
        isAirCapture: false
      });
      continue;
    }

    // defCount >= 2 with stackEnabled
    const combat = rules.stackCombat;

    if (combat === "mutual_destroy") {
      const victimIds = defenders.map((d) => d.id);
      const victimTo = sendPiecesToHangar(defenders);
      const attIds = currentAttackers.map((a) => a.id);
      const attTo = sendPiecesToHangar(currentAttackers);
      events.push({
        type: "CAPTURE",
        attackerColor,
        victimColor,
        victimPieceIds: victimIds,
        fromNodeId,
        toNodeIds: victimTo,
        isAirCapture: false,
        mutual: true,
        attackerReturned: { pieceIds: attIds, toNodeIds: attTo }
      });
      attackerSurvived = false;
    } else if (combat === "majority_or_mutual") {
      if (attCount > defCount) {
        const victimIds = defenders.map((d) => d.id);
        const toNodeIds = sendPiecesToHangar(defenders);
        events.push({
          type: "CAPTURE",
          attackerColor,
          victimColor,
          victimPieceIds: victimIds,
          fromNodeId,
          toNodeIds,
          isAirCapture: false
        });
      } else if (attCount === defCount) {
        // Equal counts: mutual destroy (prevents coexistence)
        const victimIds = defenders.map((d) => d.id);
        const victimTo = sendPiecesToHangar(defenders);
        const attIds = currentAttackers.map((a) => a.id);
        const attTo = sendPiecesToHangar(currentAttackers);
        events.push({
          type: "CAPTURE",
          attackerColor,
          victimColor,
          victimPieceIds: victimIds,
          fromNodeId,
          toNodeIds: victimTo,
          isAirCapture: false,
          mutual: true,
          attackerReturned: { pieceIds: attIds, toNodeIds: attTo }
        });
        attackerSurvived = false;
      } else {
        // attCount < defCount: defending stack wins by majority; only attacker is repelled!
        const attIds = currentAttackers.map((a) => a.id);
        const attTo = sendPiecesToHangar(currentAttackers);
        events.push({
          type: "CAPTURE",
          attackerColor: victimColor,
          victimColor: attackerColor,
          victimPieceIds: attIds,
          fromNodeId,
          toNodeIds: attTo,
          isAirCapture: false,
          repelled: true
        });
        attackerSurvived = false;
      }
    } else {
      // combat === "peel_one"
      if (attCount > defCount) {
        const victimIds = defenders.map((d) => d.id);
        const toNodeIds = sendPiecesToHangar(defenders);
        events.push({
          type: "CAPTURE",
          attackerColor,
          victimColor,
          victimPieceIds: victimIds,
          fromNodeId,
          toNodeIds,
          isAirCapture: false
        });
      } else {
        // Peel min(attCount, defCount) defender(s) AND return all attackers so two colors NEVER coexist
        const peelCount = Math.min(attCount, defCount);
        const peeled = defenders.slice(defCount - peelCount);
        const victimIds = peeled.map((d) => d.id);
        const victimTo = sendPiecesToHangar(peeled);
        const attIds = currentAttackers.map((a) => a.id);
        const attTo = sendPiecesToHangar(currentAttackers);
        events.push({
          type: "CAPTURE",
          attackerColor,
          victimColor,
          victimPieceIds: victimIds,
          fromNodeId,
          toNodeIds: victimTo,
          isAirCapture: false,
          mutual: true,
          attackerReturned: { pieceIds: attIds, toNodeIds: attTo }
        });
        attackerSurvived = false;
      }
    }
  }

  return { events, attackerSurvived };
}

function getLandingCaptureHook() {
  return (movedPieces: Piece[], allPieces: Piece[], rules: RulesConfig): AnimationEvent[] => {
    return resolveCombatOnTrack(movedPieces, allPieces, rules).events;
  };
}

function hasEnemyRoadblockAt(
  ringIndex: number,
  movingColor: ColorIdx,
  allPieces: Piece[]
): boolean {
  const counts = new Map<ColorIdx, number>();
  for (const p of allPieces) {
    if (p.state !== "track" || p.colorIdx === movingColor) continue;
    if (relStepToRingIndex(p.colorIdx, p.relStep) !== ringIndex) continue;
    counts.set(p.colorIdx, (counts.get(p.colorIdx) ?? 0) + 1);
  }
  for (const c of counts.values()) {
    if (c >= 2) return true;
  }
  return false;
}

function relToNodeIdForMove(colorIdx: ColorIdx, pieceIndex: number, relStep: number): string {
  return relStepToNodeId(colorIdx, pieceIndex, relStep);
}

function resolveAirCapture(
  attackerColor: ColorIdx,
  allPieces: Piece[]
): AnimationEvent | null {
  const shortcut = getFlightShortcut(attackerColor);
  const victims = allPieces.filter(
    (p) =>
      p.state === "home" &&
      p.colorIdx === shortcut.crossColor &&
      p.relStep === 51 + shortcut.crossHomeIndex
  );
  if (victims.length === 0) return null;
  const victimIds = victims.map((v) => v.id);
  const toNodeIds = sendPiecesToHangar(victims);
  return {
    type: "CAPTURE",
    attackerColor,
    victimColor: shortcut.crossColor,
    victimPieceIds: victimIds,
    fromNodeId: shortcut.crossNodeId,
    toNodeIds,
    isAirCapture: true
  };
}

function stateForRelStep(relStep: number): Piece["state"] {
  if (relStep <= -1) return "hangar";
  if (relStep === 0) return "launch";
  if (relStep >= 1 && relStep <= 50) return "track";
  if (relStep >= 51 && relStep <= 55) return "home";
  return "goal";
}

export interface ExecuteMoveResult {
  pieces: Piece[];
  tornados: ActiveTornado[];
  events: AnimationEvent[];
  hitTornado: boolean;
  jumped: boolean;
  flew: boolean;
  captured: boolean;
  reachedGoal: boolean;
  bounced: boolean;
  finalNodeId: string;
}

interface MoveSpec {
  pieceIds: string[];
  kind: MoveKind;
}

export function executeMove(
  inputPieces: Piece[],
  move: Pick<LegalMoveOption, "pieceIds" | "kind">,
  dice: number,
  rules: RulesConfig,
  inputTornados: ActiveTornado[],
  rng?: RngFn
): ExecuteMoveResult {
  const pieces = clonePieces(inputPieces);
  const tornados = cloneTornados(inputTornados);
  const events: AnimationEvent[] = [];

  const movingPieces = move.pieceIds
    .map((id) => pieces.find((p) => p.id === id))
    .filter((p): p is Piece => p !== undefined);

  if (movingPieces.length === 0) {
    return {
      pieces,
      tornados,
      events,
      hitTornado: false,
      jumped: false,
      flew: false,
      captured: false,
      reachedGoal: false,
      bounced: false,
      finalNodeId: ""
    };
  }

  const colorIdx = movingPieces[0].colorIdx;
  const rep = movingPieces[0];
  const isStackMove = movingPieces.length > 1;
  const captureHook = getLandingCaptureHook();

  let hitTornado = false;
  let jumped = false;
  let flew = false;
  let captured = false;
  let reachedGoal = false;
  let bounced = false;

  const trackEvents = (evs: AnimationEvent[]) => {
    for (const ev of evs) {
      if (ev.type === "CAPTURE") captured = true;
      if (ev.type === "TORNADO_TRIGGER") hitTornado = true;
      if (ev.type === "JUMP") jumped = true;
      if (ev.type === "FLY") flew = true;
      if (ev.type === "PIECE_GOAL") reachedGoal = true;
      if (ev.type === "BOUNCE_STEP") bounced = true;
    }
    events.push(...evs);
  };

  // Takeoff move
  if (move.kind === "takeoff") {
    const p = movingPieces[0];
    const fromNodeId = getPieceNodeId(p);
    p.state = "launch";
    p.relStep = 0;
    const toNodeId = getPieceNodeId(p);
    events.push({
      type: "TAKEOFF",
      colorIdx,
      pieceId: p.id,
      fromNodeId,
      toNodeId
    });
    return {
      pieces,
      tornados,
      events,
      hitTornado,
      jumped,
      flew,
      captured,
      reachedGoal,
      bounced,
      finalNodeId: toNodeId
    };
  }

  // Step-by-step walk along launch/track/home/goal
  const pieceIds = movingPieces.map((p) => p.id);
  const startRel = rep.relStep;
  let curRel = rep.relStep;
  let direction: 1 | -1 = 1;
  let bounceReason: "overshoot" | "roadblock" | null = null;
  let tornadoInterrupted = false;
  let stepsTaken = 0;

  for (let s = 1; s <= dice; s++) {
    const prevNodeId = relToNodeIdForMove(colorIdx, rep.pieceIndex, curRel);
    let nextRel = curRel + direction;

    // Handle overshoot at goal (56)
    if (direction === 1 && nextRel > 56) {
      if (rules.overshootRule === "win_anyway") {
        // Already at goal, stop
        curRel = 56;
        for (const p of movingPieces) {
          p.relStep = 56;
          p.state = "goal";
        }
        break;
      } else if (rules.overshootRule === "bounce") {
        direction = -1;
        bounceReason = "overshoot";
        nextRel = curRel - 1;
      } else {
        // exact_only shouldn't enter here, break defensively
        break;
      }
    }

    // Stop bouncing backward past track step 1 (or launch 0 when starting from launch) on a roadblock bounce
    if (direction === -1 && bounceReason === "roadblock") {
      if (nextRel < 0) break;
      if (nextRel === 0 && startRel !== 0) break;
    }

    const nextNodeId = relToNodeIdForMove(colorIdx, rep.pieceIndex, nextRel);
    for (const p of movingPieces) {
      p.relStep = nextRel;
      p.state = stateForRelStep(nextRel);
    }
    curRel = nextRel;
    stepsTaken = s;

    if (direction === -1 && bounceReason) {
      bounced = true;
      events.push({
        type: "BOUNCE_STEP",
        colorIdx,
        pieceIds,
        fromNodeId: prevNodeId,
        toNodeId: nextNodeId,
        reason: bounceReason
      });
      if (bounceReason === "roadblock" && curRel === 0) {
        break;
      }
    } else {
      events.push({
        type: "STEP",
        colorIdx,
        pieceIds,
        fromNodeId: prevNodeId,
        toNodeId: nextNodeId,
        stepIndex: s,
        totalSteps: dice
      });
    }

    // Roadblock bounce: stepping onto an enemy stack with remaining steps bounces backward
    // (e.g. from step 3, roll 4, wall at step 5 => visits 4 -> 5 -> 4 -> 3; roll 2 => lands on 5 and fights!)
    let justBouncedOffWall = false;
    if (
      direction === 1 &&
      rules.stackEnabled &&
      rules.stackRoadblock &&
      s < dice &&
      curRel >= 1 &&
      curRel <= 50 &&
      hasEnemyRoadblockAt(relStepToRingIndex(colorIdx, curRel), colorIdx, pieces)
    ) {
      direction = -1;
      bounceReason = "roadblock";
      bounced = true;
      justBouncedOffWall = true;
    }

    // Check pass-by tornado trigger on intermediate steps
    if (
      !justBouncedOffWall &&
      rules.tornado.enabled &&
      rules.tornado.triggerOn === "pass" &&
      s < dice &&
      curRel >= 1 &&
      curRel <= 50
    ) {
      const curRing = relStepToRingIndex(colorIdx, curRel);
      const t = tornados.find((item) => item.ringIndex === curRing);
      if (t) {
        const tEvs = resolveTornadoTrigger(
          t,
          movingPieces,
          pieces,
          tornados,
          rules,
          rng,
          0,
          captureHook
        );
        trackEvents(tEvs);
        tornadoInterrupted = true;
        break;
      }
    }
  }

  // If interrupted by pass-by tornado, stop here
  if (tornadoInterrupted) {
    return {
      pieces,
      tornados,
      events,
      hitTornado,
      jumped,
      flew,
      captured,
      reachedGoal,
      bounced,
      finalNodeId: getPieceNodeId(movingPieces[0])
    };
  }

  // Check goal arrival
  if (curRel === 56) {
    for (const p of movingPieces) {
      p.relStep = 56;
      p.state = "goal";
    }
    reachedGoal = true;
    events.push({
      type: "PIECE_GOAL",
      colorIdx,
      pieceIds,
      nodeId: `goal_${colorIdx}`
    });
    return {
      pieces,
      tornados,
      events,
      hitTornado,
      jumped,
      flew,
      captured,
      reachedGoal,
      bounced,
      finalNodeId: `goal_${colorIdx}`
    };
  }

  // Suppress jump/fly/combat if we bounced back to launch or stopped inside home stretch
  if (curRel <= 0 || curRel >= 51 || stepsTaken === 0) {
    return {
      pieces,
      tornados,
      events,
      hitTornado,
      jumped,
      flew,
      captured,
      reachedGoal,
      bounced,
      finalNodeId: getPieceNodeId(movingPieces[0])
    };
  }

  // We are on outer ring (1..50).
  const runRingLandingCombatAndTornado = (): boolean => {
    const alive = movingPieces.filter((p) => p.state === "track");
    if (alive.length === 0) return false;

    // 1. Combat on landing tile
    const combat = resolveCombatOnTrack(alive, pieces, rules);
    trackEvents(combat.events);
    if (!combat.attackerSurvived) return false;

    // 2. Tornado on landing tile (both "land" and "pass" trigger on final landing!)
    const stillAlive = movingPieces.filter((p) => p.state === "track");
    if (stillAlive.length === 0) return false;
    if (rules.tornado.enabled) {
      const curRing = relStepToRingIndex(colorIdx, stillAlive[0].relStep);
      const t = tornados.find((item) => item.ringIndex === curRing);
      if (t) {
        const tEvs = resolveTornadoTrigger(
          t,
          stillAlive,
          pieces,
          tornados,
          rules,
          rng,
          0,
          captureHook
        );
        trackEvents(tEvs);
        return false; // Blown away — stop chaining jump/fly
      }
    }
    return true;
  };

  // Resolve landing combat & tornado at initial landing tile
  if (!runRingLandingCombatAndTornado()) {
    return {
      pieces,
      tornados,
      events,
      hitTornado,
      jumped,
      flew,
      captured,
      reachedGoal,
      bounced,
      finalNodeId: getPieceNodeId(movingPieces[0])
    };
  }

  const canJumpNow = rules.enableJump && (!isStackMove || rules.stackCanJump);
  const canFlyNow = rules.enableFlight && (!isStackMove || rules.stackCanFly);

  const performJump = (fromRel: number): boolean => {
    const targetRel = fromRel + 4;
    if (targetRel > 50) return false;
    const fromNodeId = relToNodeIdForMove(colorIdx, rep.pieceIndex, fromRel);
    const toNodeId = relToNodeIdForMove(colorIdx, rep.pieceIndex, targetRel);
    const alive = movingPieces.filter((p) => p.state === "track");
    if (alive.length === 0) return false;
    for (const p of alive) {
      p.relStep = targetRel;
      p.state = "track";
    }
    jumped = true;
    events.push({
      type: "JUMP",
      colorIdx,
      pieceIds: alive.map((p) => p.id),
      fromNodeId,
      toNodeId
    });
    curRel = targetRel;
    return runRingLandingCombatAndTornado();
  };

  const performFly = (): boolean => {
    const shortcut = getFlightShortcut(colorIdx);
    const alive = movingPieces.filter((p) => p.state === "track");
    if (alive.length === 0) return false;
    for (const p of alive) {
      p.relStep = shortcut.endRelStep;
      p.state = "track";
    }
    flew = true;
    events.push({
      type: "FLY",
      colorIdx,
      pieceIds: alive.map((p) => p.id),
      fromNodeId: shortcut.startNodeId,
      toNodeId: shortcut.endNodeId,
      crossNodeId: shortcut.crossNodeId
    });
    curRel = shortcut.endRelStep;

    if (rules.enableAirCapture) {
      const airCap = resolveAirCapture(colorIdx, pieces);
      if (airCap) {
        captured = true;
        events.push(airCap);
      }
    }
    return runRingLandingCombatAndTornado();
  };

  // Stop at home entrance (50) — NEVER jump past 50
  if (curRel === 50) {
    return {
      pieces,
      tornados,
      events,
      hitTornado,
      jumped,
      flew,
      captured,
      reachedGoal,
      bounced,
      finalNodeId: getPieceNodeId(movingPieces[0])
    };
  }

  // Case A: Landed on flight shortcut start (relStep 18)
  if (curRel === 18) {
    if (canFlyNow) {
      const survived = performFly(); // 18 -> 30
      if (survived && canJumpNow && rules.allowFlyThenJump && (curRel as number) === 30) {
        performJump(30); // 30 -> 34
      }
    } else if (canJumpNow) {
      performJump(18); // 18 -> 22
    }
  } else if (isOwnColorRingStep(curRel) && curRel <= 46 && canJumpNow) {
    // Case B: Landed on own-color tile (including 14 -> 18)
    const survived = performJump(curRel);
    if (survived && (curRel as number) === 18 && canFlyNow && rules.allowJumpThenFly) {
      performFly(); // 14 -> 18 -> 30
    }
  }

  return {
    pieces,
    tornados,
    events,
    hitTornado,
    jumped,
    flew,
    captured,
    reachedGoal,
    bounced,
    finalNodeId: getPieceNodeId(movingPieces[0])
  };
}

function buildPreviewFromEvents(fromNodeId: string, events: AnimationEvent[]): string[] {
  const path = [fromNodeId];
  for (const ev of events) {
    if (
      ev.type === "TAKEOFF" ||
      ev.type === "STEP" ||
      ev.type === "BOUNCE_STEP" ||
      ev.type === "JUMP" ||
      ev.type === "FLY"
    ) {
      if (path[path.length - 1] !== ev.toNodeId) {
        path.push(ev.toNodeId);
      }
    } else if (ev.type === "TORNADO_TRIGGER") {
      // Stop preview at the tornado node before random RNG scatter
      break;
    }
  }
  return path;
}

function detectWillHitTornado(
  spec: MoveSpec,
  inputPieces: Piece[],
  dice: number,
  rules: RulesConfig,
  tornados: ActiveTornado[]
): boolean {
  if (!rules.tornado.enabled || tornados.length === 0 || spec.kind === "takeoff") return false;
  const rep = inputPieces.find((p) => p.id === spec.pieceIds[0]);
  if (!rep) return false;
  const tornadoSet = new Set(tornados.map((t) => t.ringIndex));

  // Simulate deterministic path (tornado disabled so we see exact ring cells visited)
  const noTornadoRules: RulesConfig = {
    ...rules,
    tornado: { ...rules.tornado, enabled: false }
  };
  const sim = executeMove(inputPieces, spec, dice, noTornadoRules, []);

  let curRel = rep.relStep;
  const colorIdx = rep.colorIdx;
  const totalStepEvents = sim.events.filter((e) => e.type === "STEP" || e.type === "BOUNCE_STEP");

  for (let i = 0; i < totalStepEvents.length; i++) {
    const ev = totalStepEvents[i];
    if (ev.type !== "STEP" && ev.type !== "BOUNCE_STEP") continue;
    const isLast = i === totalStepEvents.length - 1;
    // Check ring index from nodeId
    if (ev.toNodeId.startsWith("ring_")) {
      const ri = Number(ev.toNodeId.slice(5));
      if (tornadoSet.has(ri)) {
        if (rules.tornado.triggerOn === "pass" || isLast) {
          return true;
        }
      }
    }
    curRel = ev.type === "STEP" ? curRel + 1 : curRel - 1;
  }

  for (const ev of sim.events) {
    if ((ev.type === "JUMP" || ev.type === "FLY") && ev.toNodeId.startsWith("ring_")) {
      const ri = Number(ev.toNodeId.slice(5));
      if (tornadoSet.has(ri)) {
        return true;
      }
    }
  }
  void curRel;
  void colorIdx;
  return false;
}

export function computeLegalMoves(
  pieces: Piece[],
  colorIdx: ColorIdx,
  dice: number,
  rules: RulesConfig,
  tornados: ActiveTornado[]
): LegalMoveOption[] {
  const myPieces = pieces.filter((p) => p.colorIdx === colorIdx && p.state !== "goal");
  const candidates: MoveSpec[] = [];

  const canTakeoff = rules.takeoffRolls.includes(dice);
  if (canTakeoff) {
    for (const p of myPieces) {
      if (p.state === "hangar") {
        candidates.push({ pieceIds: [p.id], kind: "takeoff" });
      }
    }
  }

  // Launch pieces always move individually
  for (const p of myPieces) {
    if (p.state === "launch") {
      candidates.push({ pieceIds: [p.id], kind: "move" });
    }
  }

  // Group track pieces by ringIndex for stacking
  const trackGroups = new Map<number, Piece[]>();
  for (const p of myPieces) {
    if (p.state === "track") {
      const ri = relStepToRingIndex(p.colorIdx, p.relStep);
      const list = trackGroups.get(ri) ?? [];
      list.push(p);
      trackGroups.set(ri, list);
    } else if (p.state === "home") {
      if (rules.overshootRule === "exact_only" && p.relStep + dice > 56) {
        continue;
      }
      candidates.push({ pieceIds: [p.id], kind: "move" });
    }
  }

  for (const group of trackGroups.values()) {
    if (!rules.stackEnabled || group.length === 1 || rules.stackMovePolicy === "single_only") {
      for (const p of group) {
        candidates.push({ pieceIds: [p.id], kind: "move" });
      }
    } else {
      // Stacked group (size >= 2) with stackEnabled
      candidates.push({
        pieceIds: group.map((p) => p.id),
        kind: "move_stack"
      });
      if (rules.stackMovePolicy === "both") {
        candidates.push({
          pieceIds: [group[0].id],
          kind: "split_stack"
        });
      }
    }
  }

  const options: LegalMoveOption[] = [];

  for (let idx = 0; idx < candidates.length; idx++) {
    const spec = candidates[idx];
    const rep = pieces.find((p) => p.id === spec.pieceIds[0])!;
    const fromNodeId = getPieceNodeId(rep);

    // Run deterministic preview (no tornado RNG) to inspect flags cleanly
    const noTornadoRules: RulesConfig = {
      ...rules,
      tornado: { ...rules.tornado, enabled: false }
    };
    const sim = executeMove(pieces, spec, dice, noTornadoRules, []);
    const willHitTornado = detectWillHitTornado(spec, pieces, dice, rules, tornados);
    const previewPath = buildPreviewFromEvents(fromNodeId, sim.events);
    const toNodeId = previewPath[previewPath.length - 1] ?? fromNodeId;

    let willStack = false;
    let stackResultSize: number | undefined;
    if (
      rules.stackEnabled &&
      !willHitTornado &&
      spec.kind !== "takeoff" &&
      toNodeId !== fromNodeId
    ) {
      const movingIdSet = new Set(spec.pieceIds);
      const survivingMoved = sim.pieces.filter(
        (p) => movingIdSet.has(p.id) && p.state === "track"
      );
      if (survivingMoved.length > 0) {
        const destRing = relStepToRingIndex(colorIdx, survivingMoved[0].relStep);
        const otherFriendly = sim.pieces.filter(
          (p) =>
            !movingIdSet.has(p.id) &&
            p.colorIdx === colorIdx &&
            p.state === "track" &&
            relStepToRingIndex(p.colorIdx, p.relStep) === destRing
        );
        if (otherFriendly.length > 0) {
          willStack = true;
          stackResultSize = survivingMoved.length + otherFriendly.length;
        }
      }
    }

    const tags: string[] = [];
    if (spec.kind === "takeoff") tags.push(`#${rep.pieceIndex + 1} · 起飞`);
    else if (spec.kind === "move_stack") tags.push(`叠机×${spec.pieceIds.length}`);
    else if (spec.kind === "split_stack") tags.push("拆机");
    else tags.push(`#${rep.pieceIndex + 1}`);

    if (sim.reachedGoal) tags.push("到终点");
    if (sim.flew) tags.push("大飞");
    if (sim.jumped) tags.push("跳跃");
    if (sim.captured) tags.push("撞子");
    if (sim.bounced) tags.push("反弹");
    if (willHitTornado) tags.push("龙卷风");
    if (willStack) tags.push(`成叠×${stackResultSize ?? 2}`);

    options.push({
      moveId: `${spec.kind}_${spec.pieceIds.join("_")}_${idx}`,
      kind: spec.kind,
      pieceIds: spec.pieceIds,
      fromNodeId,
      toNodeId,
      previewPath,
      willJump: sim.jumped,
      willFly: sim.flew,
      willCapture: sim.captured,
      willGoal: sim.reachedGoal,
      willHitTornado,
      willBounce: sim.bounced,
      willStack,
      ...(stackResultSize !== undefined ? { stackResultSize } : {}),
      label: tags.join(" · ")
    });
  }

  return options;
}

export function chooseAiMove(
  moves: LegalMoveOption[],
  pieces: Piece[],
  rules: RulesConfig,
  colorIdx: ColorIdx,
  tornados: ActiveTornado[] = [],
  context: AiMoveContext = {}
): LegalMoveOption {
  return chooseMasterAiMove(moves, pieces, rules, colorIdx, tornados, context);
}
