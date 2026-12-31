import {
  getFlightShortcut,
  getValidRingIndicesForColor,
  isOwnColorRingStep,
  relStepToRingIndex,
  ringIndexToRelStep
} from "../shared/board.js";
import type {
  ActiveTornado,
  AiStyle,
  ColorIdx,
  LegalMoveOption,
  Piece,
  PieceState,
  RulesConfig
} from "../shared/types.js";
import { executeMove } from "./rulesEngine.js";

export interface AiMoveContext {
  dice?: number;
  consecutiveSixes?: number;
  lastMovedPieceId?: string | null;
  activeColors?: ColorIdx[];
  rankings?: ColorIdx[];
  aiStrength?: number; // 25..100, default 100 (full Master engine)
  aiStyle?: AiStyle;   // default "balanced"
  rng?: () => number;
}

interface StyleWeights {
  wCapture: number;
  wThreat: number;
  wBlockade: number;
  wTakeoff: number;
  wSafeHome: number;
  wLead: number;
}

const STYLE_WEIGHTS: Record<AiStyle, StyleWeights> = {
  balanced: {
    wCapture: 1.0,
    wThreat: 1.32,
    wBlockade: 1.25,
    wTakeoff: 1.0,
    wSafeHome: 1.2,
    wLead: 1.0
  },
  aggressive: {
    wCapture: 1.45,
    wThreat: 0.9,
    wBlockade: 0.95,
    wTakeoff: 1.15,
    wSafeHome: 0.95,
    wLead: 1.1
  },
  defensive: {
    wCapture: 0.85,
    wThreat: 1.6,
    wBlockade: 1.45,
    wTakeoff: 0.95,
    wSafeHome: 1.35,
    wLead: 0.95
  }
};

function getHangarCost(rules: RulesConfig): number {
  const takeoffCount = Math.max(1, rules.takeoffRolls.length);
  const expectedWaitRolls = 6 / takeoffCount;
  const avgStepPerRoll = rules.enableFlight ? 4.3 : rules.enableJump ? 3.8 : 3.5;
  return expectedWaitRolls * avgStepPerRoll;
}

function getPieceLossValue(
  relStep: number,
  state: PieceState,
  hangarCost: number,
  isInTopNeeded: boolean
): number {
  if (state === "goal" || state === "hangar") return 0;
  if (state === "launch") return hangarCost * 0.85;
  const lateBonus = relStep >= 40 ? (relStep - 39) * 0.85 : 0;
  const leaderBonus = isInTopNeeded ? 5 : 0;
  return hangarCost + relStep * 0.95 + lateBonus + leaderBonus;
}

function getPieceProgressValue(
  relStep: number,
  state: PieceState,
  rules: RulesConfig,
  hangarCost: number
): number {
  if (state === "hangar") return -hangarCost;
  if (state === "launch") return 0;
  if (state === "goal") return 56 * 1.15 + 48;
  if (state === "track") return relStep * 1.1;

  // state === "home" (51..55)
  if (rules.overshootRule === "win_anyway") {
    return 56 * 1.1 + 14 + (relStep - 50) * 0.35;
  }
  if (rules.overshootRule === "exact_only") {
    // Markov ETW is identical (6.0 rolls) across 51..55 for a lone piece;
    // slightly prefer earlier cells that leave more legal dice faces.
    const legalFaceBonus = (56 - relStep) * 0.35;
    return 51 * 1.15 + 7 + legalFaceBonus;
  }
  // bounce
  const overshootFriction = relStep === 55 ? -1.4 : relStep === 54 ? -0.5 : 0;
  return relStep * 1.15 + 2 + overshootFriction;
}

function inferDiceFromMoves(
  moves: LegalMoveOption[],
  pieces: Piece[],
  rules: RulesConfig
): number {
  const noTornadoRules: RulesConfig = {
    ...rules,
    tornado: { ...rules.tornado, enabled: false }
  };

  const sample =
    moves.find((m) => m.kind !== "takeoff" && !m.willHitTornado) ??
    moves.find((m) => m.kind !== "takeoff");
  if (!sample) {
    return rules.takeoffRolls[0] ?? 6;
  }

  for (let d = 1; d <= 6; d++) {
    const sim = executeMove(pieces, sample, d, noTornadoRules, []);
    if (
      sim.jumped === sample.willJump &&
      sim.flew === sample.willFly &&
      sim.bounced === sample.willBounce &&
      sim.reachedGoal === sample.willGoal &&
      sim.finalNodeId === sample.toNodeId
    ) {
      return d;
    }
  }

  // Fallback: compare previewPath length (subtracting jump/fly hops)
  let steps = Math.max(1, sample.previewPath.length - 1);
  if (sample.willJump && sample.willFly) steps = Math.max(1, steps - 2);
  else if (sample.willJump || sample.willFly) steps = Math.max(1, steps - 1);
  return Math.min(6, Math.max(1, steps));
}

function buildRingOccupancy(pieces: Piece[]): Map<number, { colorIdx: ColorIdx; count: number }> {
  const occ = new Map<number, { colorIdx: ColorIdx; count: number }>();
  for (const p of pieces) {
    if (p.state !== "track") continue;
    const ri = relStepToRingIndex(p.colorIdx, p.relStep);
    const cur = occ.get(ri);
    if (cur && cur.colorIdx === p.colorIdx) {
      cur.count += 1;
    } else if (!cur) {
      occ.set(ri, { colorIdx: p.colorIdx, count: 1 });
    }
  }
  return occ;
}

function hasRoadblockForColor(
  ringIndex: number,
  movingColor: ColorIdx,
  occ: Map<number, { colorIdx: ColorIdx; count: number }>
): boolean {
  const entry = occ.get(ringIndex);
  return entry !== undefined && entry.colorIdx !== movingColor && entry.count >= 2;
}

interface AttackLanding {
  ringIndex: number;
  effCount: number;
}

interface OpponentTraceResult {
  landings: AttackLanding[];
  airCaptureColor: ColorIdx | null;
}

function traceOpponentAttack(
  oppColor: ColorIdx,
  startRel: number,
  effCount: number,
  dice: number,
  occ: Map<number, { colorIdx: ColorIdx; count: number }>,
  rules: RulesConfig,
  includeShortcuts: boolean
): OpponentTraceResult {
  const landings: AttackLanding[] = [];
  let airCaptureColor: ColorIdx | null = null;
  let curRel = startRel;
  let direction: 1 | -1 = 1;
  let bounceRoadblock = false;
  const isStack = effCount > 1;

  for (let s = 1; s <= dice; s++) {
    const nextRel = curRel + direction;
    if (nextRel > 50) {
      // Entered opponent's own home runway — no outer ring attack
      return { landings, airCaptureColor };
    }
    if (bounceRoadblock && (nextRel < 0 || (nextRel === 0 && startRel !== 0))) {
      break;
    }
    curRel = nextRel;

    if (
      direction === 1 &&
      rules.stackEnabled &&
      rules.stackRoadblock &&
      s < dice &&
      curRel >= 1 &&
      curRel <= 50 &&
      hasRoadblockForColor(relStepToRingIndex(oppColor, curRel), oppColor, occ)
    ) {
      direction = -1;
      bounceRoadblock = true;
      if (curRel === 0) break;
    }
  }

  if (curRel <= 0 || curRel > 50) {
    return { landings, airCaptureColor };
  }

  const landingRing = relStepToRingIndex(oppColor, curRel);
  landings.push({ ringIndex: landingRing, effCount });

  if (!includeShortcuts || curRel === 50) {
    return { landings, airCaptureColor };
  }

  const canJump = rules.enableJump && (!isStack || rules.stackCanJump);
  const canFly = rules.enableFlight && (!isStack || rules.stackCanFly);

  // Check combat blocks along jump/fly chain: if opponent lands on a DIFFERENT enemy
  // stack that could stop them, we still approximate potential threat cleanly (conservative).
  if (curRel === 18) {
    if (canFly) {
      const sc = getFlightShortcut(oppColor);
      if (rules.enableAirCapture) {
        airCaptureColor = sc.crossColor;
      }
      landings.push({ ringIndex: sc.endRing, effCount });
      if (canJump && rules.allowFlyThenJump) {
        landings.push({ ringIndex: relStepToRingIndex(oppColor, 34), effCount });
      }
    } else if (canJump) {
      landings.push({ ringIndex: relStepToRingIndex(oppColor, 22), effCount });
    }
  } else if (isOwnColorRingStep(curRel) && curRel <= 46 && canJump) {
    const jumpedRel = curRel + 4;
    landings.push({ ringIndex: relStepToRingIndex(oppColor, jumpedRel), effCount });
    if (jumpedRel === 18 && canFly && rules.allowJumpThenFly) {
      const sc = getFlightShortcut(oppColor);
      if (rules.enableAirCapture) {
        airCaptureColor = sc.crossColor;
      }
      landings.push({ ringIndex: sc.endRing, effCount });
    }
  }

  return { landings, airCaptureColor };
}

interface ThreatMap {
  // ringIndex -> list of { oppColor, dice, maxEffCount }
  ringThreats: Map<number, Map<string, { oppColor: ColorIdx; effCount: number }>>;
  // probability that opposite color flies across our home[2] next turn
  airThreatProb: number;
}

function buildThreatMap(
  pieces: Piece[],
  myColor: ColorIdx,
  rules: RulesConfig,
  activeOpponents: ColorIdx[],
  includeShortcuts: boolean
): ThreatMap {
  const ringThreats = new Map<number, Map<string, { oppColor: ColorIdx; effCount: number }>>();
  const occ = buildRingOccupancy(pieces);
  const oppSet = new Set(activeOpponents);
  const oppositeColor = ((myColor + 2) % 4) as ColorIdx;
  let airThreatHits = 0;

  for (const opp of oppSet) {
    const oppPieces = pieces.filter((p) => p.colorIdx === opp && p.state !== "goal" && p.state !== "hangar");
    if (oppPieces.length === 0) continue;

    // Collect distinct movable groups for opponent
    const groups: Array<{ startRel: number; counts: number[] }> = [];
    const trackByRing = new Map<number, { startRel: number; count: number }>();

    for (const p of oppPieces) {
      if (p.state === "launch") {
        groups.push({ startRel: 0, counts: [1] });
      } else if (p.state === "track") {
        const ri = relStepToRingIndex(opp, p.relStep);
        const existing = trackByRing.get(ri);
        if (existing) {
          existing.count += 1;
        } else {
          trackByRing.set(ri, { startRel: p.relStep, count: 1 });
        }
      }
    }

    for (const g of trackByRing.values()) {
      if (!rules.stackEnabled || g.count === 1 || rules.stackMovePolicy === "single_only") {
        groups.push({ startRel: g.startRel, counts: [1] });
      } else if (rules.stackMovePolicy === "together_only") {
        groups.push({ startRel: g.startRel, counts: [g.count] });
      } else {
        // "both": enemy can either move full stack OR split 1 piece
        groups.push({ startRel: g.startRel, counts: [g.count, 1] });
      }
    }

    for (let d = 1; d <= 6; d++) {
      let oppositeCanAirCaptureOnDie = false;
      for (const g of groups) {
        for (const effCount of g.counts) {
          const trace = traceOpponentAttack(
            opp,
            g.startRel,
            effCount,
            d,
            occ,
            rules,
            includeShortcuts
          );
          if (trace.airCaptureColor === myColor && opp === oppositeColor) {
            oppositeCanAirCaptureOnDie = true;
          }
          for (const landing of trace.landings) {
            let mapForRing = ringThreats.get(landing.ringIndex);
            if (!mapForRing) {
              mapForRing = new Map();
              ringThreats.set(landing.ringIndex, mapForRing);
            }
            const key = `${opp}_${d}`;
            const prev = mapForRing.get(key);
            if (!prev || landing.effCount > prev.effCount) {
              mapForRing.set(key, { oppColor: opp, effCount: landing.effCount });
            }
          }
        }
      }
      if (oppositeCanAirCaptureOnDie) {
        airThreatHits += 1;
      }
    }
  }

  return {
    ringThreats,
    airThreatProb: Math.min(1, airThreatHits / 6)
  };
}

function estimateCombatNetLoss(
  myCount: number,
  myPieceLoss: number,
  enemyCount: number,
  enemyPieceLossAvg: number,
  rules: RulesConfig
): number {
  if (!rules.stackEnabled || rules.stackCombat === "attacker_wins_all" || myCount === 1) {
    return myPieceLoss;
  }
  const combat = rules.stackCombat;
  if (combat === "mutual_destroy") {
    return Math.max(0, myPieceLoss - enemyPieceLossAvg * 0.35);
  }
  if (combat === "majority_or_mutual") {
    if (enemyCount > myCount) return myPieceLoss;
    if (enemyCount === myCount) return Math.max(0, myPieceLoss - enemyPieceLossAvg * 0.35);
    return 0; // Enemy gets repelled!
  }
  // peel_one
  if (enemyCount > myCount) return myPieceLoss;
  const peelFraction = Math.min(enemyCount, myCount) / myCount;
  return Math.max(0, myPieceLoss * peelFraction - enemyPieceLossAvg * 0.3);
}

function evaluateBoardRisk(
  pieces: Piece[],
  myColor: ColorIdx,
  rules: RulesConfig,
  activeOpponents: ColorIdx[],
  hangarCost: number,
  topIds: Set<string>,
  includeShortcuts: boolean,
  extraTurnDiscount: number
): number {
  if (activeOpponents.length === 0) return 0;
  const threatMap = buildThreatMap(pieces, myColor, rules, activeOpponents, includeShortcuts);
  const myPieces = pieces.filter((p) => p.colorIdx === myColor && p.state !== "goal" && p.state !== "hangar");

  let totalRisk = 0;

  // Group friendly pieces on outer ring
  const myRingGroups = new Map<number, Piece[]>();
  for (const p of myPieces) {
    if (p.state === "track") {
      const ri = relStepToRingIndex(myColor, p.relStep);
      const list = myRingGroups.get(ri) ?? [];
      list.push(p);
      myRingGroups.set(ri, list);
    } else if (p.state === "home" && p.relStep === 53 && rules.enableAirCapture) {
      const loss = getPieceLossValue(53, "home", hangarCost, topIds.has(p.id));
      if (threatMap.airThreatProb > 0) {
        totalRisk += threatMap.airThreatProb * loss * extraTurnDiscount;
      } else {
        // Small precautionary penalty if opposite color still has active pieces before step 18
        const oppColor = ((myColor + 2) % 4) as ColorIdx;
        if (activeOpponents.includes(oppColor)) {
          const oppBehind = pieces.some(
            (op) =>
              op.colorIdx === oppColor &&
              op.state !== "goal" &&
              op.state !== "home" &&
              op.relStep < 18
          );
          if (oppBehind) {
            totalRisk += 5.5;
          }
        }
      }
    }
  }

  for (const [ringIndex, group] of myRingGroups.entries()) {
    const threats = threatMap.ringThreats.get(ringIndex);
    if (!threats || threats.size === 0) continue;

    let myGroupLoss = 0;
    for (const p of group) {
      myGroupLoss += getPieceLossValue(p.relStep, "track", hangarCost, topIds.has(p.id));
    }

    // Aggregate probability per opponent (so 6 dice faces map to pOpp <= 1)
    const lossByOpp = new Map<ColorIdx, { hitDice: number; weightedLossSum: number }>();
    for (const t of threats.values()) {
      // Rough average enemy piece value at this ring
      const enemyRelApprox = ringIndexToRelStep(t.oppColor, ringIndex) ?? 20;
      const enemyLoss = t.effCount * (hangarCost + enemyRelApprox * 0.9);
      const netLoss = estimateCombatNetLoss(
        group.length,
        myGroupLoss,
        t.effCount,
        enemyLoss,
        rules
      );
      if (netLoss <= 0) continue;

      const acc = lossByOpp.get(t.oppColor) ?? { hitDice: 0, weightedLossSum: 0 };
      acc.hitDice += 1;
      acc.weightedLossSum += netLoss;
      lossByOpp.set(t.oppColor, acc);
    }

    let surviveProb = 1;
    let totalWeightedLoss = 0;
    let totalProbWeight = 0;
    for (const acc of lossByOpp.values()) {
      const pOpp = Math.min(1, acc.hitDice / 6);
      const avgLoss = acc.weightedLossSum / acc.hitDice;
      surviveProb *= 1 - pOpp;
      totalWeightedLoss += avgLoss * pOpp;
      totalProbWeight += pOpp;
    }

    if (totalProbWeight > 0) {
      const pCapture = 1 - surviveProb;
      const avgLoss = totalWeightedLoss / totalProbWeight;
      totalRisk += pCapture * avgLoss * extraTurnDiscount;
    }
  }

  return totalRisk;
}

function detectFirstHitTornado(
  prePieces: Piece[],
  move: LegalMoveOption,
  dice: number,
  rules: RulesConfig,
  tornados: ActiveTornado[]
): { tornado: ActiveTornado; relAtHit: number } | null {
  if (!rules.tornado.enabled || tornados.length === 0 || move.kind === "takeoff") {
    return null;
  }
  const rep = prePieces.find((p) => p.id === move.pieceIds[0]);
  if (!rep) return null;

  const tornadoByRing = new Map<number, ActiveTornado>();
  for (const t of tornados) {
    tornadoByRing.set(t.ringIndex, t);
  }

  const noTornadoRules: RulesConfig = {
    ...rules,
    tornado: { ...rules.tornado, enabled: false }
  };
  const sim = executeMove(prePieces, move, dice, noTornadoRules, []);
  const colorIdx = rep.colorIdx;

  const stepEvents = sim.events.filter((e) => e.type === "STEP" || e.type === "BOUNCE_STEP");
  for (let i = 0; i < stepEvents.length; i++) {
    const ev = stepEvents[i];
    if (ev.type !== "STEP" && ev.type !== "BOUNCE_STEP") continue;
    const isLast = i === stepEvents.length - 1;
    if (ev.toNodeId.startsWith("ring_")) {
      const ri = Number(ev.toNodeId.slice(5));
      const t = tornadoByRing.get(ri);
      if (t && (rules.tornado.triggerOn === "pass" || isLast)) {
        const relAtHit = ringIndexToRelStep(colorIdx, ri) ?? rep.relStep;
        return { tornado: t, relAtHit };
      }
    }
  }

  for (const ev of sim.events) {
    if ((ev.type === "JUMP" || ev.type === "FLY") && ev.toNodeId.startsWith("ring_")) {
      const ri = Number(ev.toNodeId.slice(5));
      const t = tornadoByRing.get(ri);
      if (t) {
        const relAtHit = ringIndexToRelStep(colorIdx, ri) ?? rep.relStep;
        return { tornado: t, relAtHit };
      }
    }
  }

  return null;
}

function evaluateTornadoEV(
  colorIdx: ColorIdx,
  tornado: ActiveTornado,
  relAtHit: number,
  affectedCount: number,
  pieces: Piece[],
  rules: RulesConfig,
  tornados: ActiveTornado[],
  hangarCost: number
): number {
  const cfg = rules.tornado;
  const hitCount =
    affectedCount > 1 && cfg.stackReaction === "peel_one" ? 1 : affectedCount;

  if (cfg.effect === "back_to_hangar") {
    return -hitCount * getPieceLossValue(relAtHit, "track", hangarCost, false);
  }

  if (cfg.effect === "retreat_range") {
    const lo = Math.max(1, cfg.retreatMin);
    const hi = Math.max(lo, cfg.retreatMax);
    let deltaSum = 0;
    const span = hi - lo + 1;
    for (let r = lo; r <= hi; r++) {
      const destRel = Math.max(0, relAtHit - r);
      deltaSum += destRel - relAtHit;
    }
    const meanDelta = deltaSum / span;
    return hitCount * meanDelta * 1.1;
  }

  // effect === "random_ring": exact mean across all valid ring indices excluding current ring
  const validRings = getValidRingIndicesForColor(colorIdx).filter(
    (ri) => ri !== tornado.ringIndex
  );
  if (validRings.length === 0) return 0;

  let relSum = 0;
  let captureEv = 0;
  const tornadoSet = new Set(tornados.map((t) => t.ringIndex));
  let enemyOccCount = 0;
  let occupiedEnemyRings: Map<number, number> | null = null;
  if (cfg.triggerLandingEffects) {
    occupiedEnemyRings = new Map();
    for (const p of pieces) {
      if (p.state === "track" && p.colorIdx !== colorIdx) {
        const ri = relStepToRingIndex(p.colorIdx, p.relStep);
        occupiedEnemyRings.set(ri, (occupiedEnemyRings.get(ri) ?? 0) + 1);
      }
    }
  }

  for (const ri of validRings) {
    const destRel = ringIndexToRelStep(colorIdx, ri)!;
    relSum += destRel - relAtHit;
    if (occupiedEnemyRings && occupiedEnemyRings.has(ri)) {
      enemyOccCount += 1;
      const eCount = occupiedEnemyRings.get(ri)!;
      if (!rules.stackEnabled || eCount === 1 || rules.stackCombat === "attacker_wins_all") {
        captureEv += hangarCost * 0.5;
      } else if (cfg.stackReaction === "move_together" && hitCount > eCount) {
        captureEv += hangarCost * 0.7;
      } else {
        captureEv -= hangarCost * 0.3;
      }
    }
  }
  void enemyOccCount;

  const meanDelta = relSum / validRings.length;
  const landingCapBonus =
    occupiedEnemyRings !== null ? captureEv / validRings.length : 0;

  // Small risk penalty if scattered onto another tornado when late-game
  const otherTornadoCount = Math.max(
    0,
    tornadoSet.size - (tornadoSet.has(tornado.ringIndex) ? 1 : 0)
  );
  const chainDrag =
    cfg.triggerLandingEffects && otherTornadoCount > 0 && relAtHit > 25
      ? -(otherTornadoCount / validRings.length) * 6
      : 0;

  return hitCount * (meanDelta * 1.15 + landingCapBonus + chainDrag);
}

function getActiveOpponents(
  pieces: Piece[],
  myColor: ColorIdx,
  context: AiMoveContext
): ColorIdx[] {
  const ranked = new Set(context.rankings ?? []);
  if (context.activeColors && context.activeColors.length > 0) {
    return context.activeColors.filter((c) => c !== myColor && !ranked.has(c));
  }
  const seen = new Set<ColorIdx>();
  for (const p of pieces) {
    if (p.colorIdx !== myColor && !ranked.has(p.colorIdx)) {
      seen.add(p.colorIdx);
    }
  }
  return Array.from(seen);
}

/**
 * Unified rule-adaptive Master AI engine (zero LLM, < 1ms/move).
 * All full tactical modules are always enabled:
 * - Exact simulation & real combat outcome (never rewards suicide/repelled)
 * - Dynamic takeoff scarcity valuation (`6 / |takeoffRolls|`)
 * - Full 1-ply opponent threat map (incl. jump/fly/air-capture/roadblock)
 * - Stack/roadblock/split tactics, `exact_only` dead-zone spreading, `piecesToWin` focus
 * - Exact tornado EV + drift caution, 3-sixes penalty protection
 * Lower `aiStrength` (25..100) adds calibrated score jitter while keeping
 * hard guardrails against voluntary suicidal crashes and missing immediate wins.
 */
export function chooseMasterAiMove(
  moves: LegalMoveOption[],
  pieces: Piece[],
  rules: RulesConfig,
  colorIdx: ColorIdx,
  tornados: ActiveTornado[] = [],
  context: AiMoveContext = {}
): LegalMoveOption {
  if (moves.length <= 1) return moves[0];

  const isMaster = true;
  const style: AiStyle = context.aiStyle ?? "balanced";
  const strength = Math.max(25, Math.min(100, Math.round(context.aiStrength ?? 100)));
  const rng = context.rng ?? Math.random;
  const weights = STYLE_WEIGHTS[style] ?? STYLE_WEIGHTS.balanced;
  const dice = context.dice ?? inferDiceFromMoves(moves, pieces, rules);
  const consecutiveSixes = context.consecutiveSixes ?? 0;
  const activeOpponents = getActiveOpponents(pieces, colorIdx, context);
  const hangarCost = getHangarCost(rules);

  const myPrePieces = pieces.filter((p) => p.colorIdx === colorIdx);
  const myGoalCount = myPrePieces.filter((p) => p.state === "goal").length;
  const myOutPieces = myPrePieces.filter(
    (p) => p.state === "launch" || p.state === "track" || p.state === "home"
  );
  const myOutCount = myOutPieces.length;
  const myLaunchCount = myPrePieces.filter((p) => p.state === "launch").length;
  const neededPieces = Math.max(1, rules.piecesToWin - myGoalCount);

  // Identify top `neededPieces` leading pieces for piecesToWin focus
  const topSorted = [...myOutPieces].sort((a, b) => b.relStep - a.relStep);
  const topIds = new Set(topSorted.slice(0, neededPieces).map((p) => p.id));

  // If this roll grants an extra turn (and won't trigger 3-sixes penalty), immediate threat is discounted
  const getsExtraTurnNow =
    dice === 6 && rules.extraRollOnSix && !(consecutiveSixes >= 2 && rules.threeSixesPenalty !== "none");
  const extraTurnRiskDiscount = getsExtraTurnNow ? 0.58 : 1.0;

  // Baseline pre-move threat (so rescuing a threatened piece earns positive delta!)
  const preRisk = evaluateBoardRisk(
    pieces,
    colorIdx,
    rules,
    activeOpponents,
    hangarCost,
    topIds,
    isMaster,
    extraTurnRiskDiscount
  );

  // Precompute enemy runner positions for blockade valuation
  const enemyTrackSteps = isMaster
    ? pieces
        .filter((p) => p.colorIdx !== colorIdx && p.state === "track" && activeOpponents.includes(p.colorIdx))
        .map((p) => ({ colorIdx: p.colorIdx, ring: relStepToRingIndex(p.colorIdx, p.relStep), relStep: p.relStep }))
    : [];

  // Map old last-moved piece loss for 3-sixes protection
  const oldLastId = context.lastMovedPieceId ?? null;
  const oldLastPiece =
    oldLastId !== null
      ? myPrePieces.find((p) => p.id === oldLastId && p.state !== "hangar" && p.state !== "goal")
      : undefined;
  const oldLastLoss = oldLastPiece
    ? getPieceLossValue(oldLastPiece.relStep, oldLastPiece.state, hangarCost, topIds.has(oldLastPiece.id))
    : 0;

  // Pre-move progress sum
  let preProgress = 0;
  for (const p of myPrePieces) {
    preProgress += getPieceProgressValue(p.relStep, p.state, rules, hangarCost);
  }

  const noTornadoRules: RulesConfig = {
    ...rules,
    tornado: { ...rules.tornado, enabled: false }
  };

  const evaluated: Array<{
    move: LegalMoveOption;
    score: number;
    immediateWin: boolean;
    isRepelledSuicide: boolean;
  }> = [];

  for (const move of moves) {
    let score = 0;
    let immediateWin = false;
    const rep = myPrePieces.find((p) => p.id === move.pieceIds[0]);
    if (!rep) continue;

    // 1. Check if move hits a tornado (use deterministic pre-tornado path for clean evaluation)
    const tornadoHit = detectFirstHitTornado(pieces, move, dice, rules, tornados);
    const sim = executeMove(pieces, move, dice, noTornadoRules, []);

    // 2. Real Combat Outcome (NEVER reward suicide/repelled!)
    // If a pass-by tornado interrupts the move before landing, skip downstream combat events.
    const tornadoInterruptsBeforeLanding =
      tornadoHit !== null && rules.tornado.triggerOn === "pass";
    let combatScore = 0;
    let sufferedSuicideOrRepel = false;
    let wasRepelled = false;
    if (!tornadoInterruptsBeforeLanding) {
      for (const ev of sim.events) {
        if (ev.type !== "CAPTURE") continue;

        if (ev.repelled) {
          // Our attacker bounced off a bigger enemy stack and died with ZERO enemy killed!
          sufferedSuicideOrRepel = true;
          wasRepelled = true;
          let myLost = 0;
          for (const vid of ev.victimPieceIds) {
            const vp = myPrePieces.find((p) => p.id === vid);
            const loss = vp
              ? getPieceLossValue(vp.relStep, vp.state, hangarCost, topIds.has(vp.id))
              : hangarCost;
            myLost += loss;
          }
          combatScore -= myLost * 2.2 + 220;
        } else if (ev.mutual) {
        let enemyGain = 0;
        for (const vid of ev.victimPieceIds) {
          const ep = pieces.find((p) => p.id === vid);
          enemyGain += ep ? hangarCost + ep.relStep * 0.95 : hangarCost;
        }
        let myLost = 0;
        for (const aid of ev.attackerReturned?.pieceIds ?? move.pieceIds) {
          const ap = myPrePieces.find((p) => p.id === aid);
          myLost += ap
            ? getPieceLossValue(ap.relStep, ap.state, hangarCost, topIds.has(ap.id))
            : hangarCost;
        }
        // Only treat mutual trade as positive when enemy loss significantly outweighs ours
        const tradeDiff = enemyGain * weights.wCapture - myLost * 1.15;
        combatScore += tradeDiff;
        if (tradeDiff < 0) sufferedSuicideOrRepel = true;
      } else {
        // Clean kill (ground or air capture!)
        for (const vid of ev.victimPieceIds) {
          const ep = pieces.find((p) => p.id === vid);
          const victimVal = ep
            ? hangarCost + ep.relStep * 1.0 + (ep.relStep >= 38 ? 10 : 0) + (ev.isAirCapture ? 12 : 0)
            : hangarCost;
          combatScore += victimVal * 0.9 * weights.wCapture;
        }
      }
      }
    }
    score += combatScore;

    // 3. Tornado EV (only subtract/add EV when hit; adjust progress cleanly to pre-tornado position!)
    if (tornadoHit) {
      const evScore = evaluateTornadoEV(
        colorIdx,
        tornadoHit.tornado,
        tornadoHit.relAtHit,
        move.pieceIds.length,
        pieces,
        rules,
        tornados,
        hangarCost
      );
      score += evScore;

      // Escaping a threatened tile via positive-EV random_ring warp drops immediate hunt risk
      if (rules.tornado.effect === "random_ring" && evScore > 0 && rep.state === "track" && preRisk > 0) {
        score += Math.min(16, preRisk * 0.38) * weights.wThreat;
      } else if (sim.flew && evScore < 0) {
        score -= 5; // minor adjustment so we don't overrate flying straight into disaster
      }
    }

    // 4. Progress & Goal Completion
    const postMyPieces = sim.pieces.filter((p) => p.colorIdx === colorIdx);
    let postProgress = 0;
    let newGoals = 0;
    for (const p of postMyPieces) {
      postProgress += getPieceProgressValue(p.relStep, p.state, rules, hangarCost);
      if (p.state === "goal") newGoals += 1;
    }
    const progressDelta = tornadoHit ? (tornadoHit.relAtHit - rep.relStep) * 1.1 * move.pieceIds.length : postProgress - preProgress;
    score += progressDelta;

    const goalsGained = newGoals - myGoalCount;
    if (goalsGained > 0) {
      score += goalsGained * 75 * weights.wSafeHome;
      if (newGoals >= rules.piecesToWin) {
        score += 500; // Immediate victory!
        immediateWin = true;
      }
    }

    // 5. Dynamic Takeoff Valuation (scaled by scarcity & fleet vs piecesToWin)
    if (move.kind === "takeoff") {
      const scarcity = 6 / Math.max(1, rules.takeoffRolls.length); // 6 for [6], 3 for [5,6], 2 for [2,4,6]
      const scarcityMult = Math.min(1.8, Math.max(0.55, scarcity / 3.5));

      if (myOutCount >= neededPieces) {
        // Already have enough active pieces on the board to finish!
        // Save scarce takeoff rolls for moving existing runners (unless 3-sixes protection overrides).
        score -= rules.takeoffRolls.length === 1 ? 18 : 10;
      } else {
        let baseTakeoff = 12;
        if (myOutCount === 0) baseTakeoff = 60;
        else if (myOutCount === 1) baseTakeoff = neededPieces >= 2 ? 36 : 16;
        else if (myOutCount === 2) baseTakeoff = neededPieces >= 3 ? 22 : 10;
        else if (myOutCount === 3) baseTakeoff = neededPieces >= 4 ? 14 : 6;

        // Launch pad congestion minor nudge
        if (myLaunchCount >= 2) baseTakeoff -= 4;

        // Note: progressDelta already added `hangarCost` when moving hangar -> launch!
        // So keep baseTakeoff moderate to balance against flying/capturing/goal without blindly overriding winning plays.
        score += baseTakeoff * scarcityMult * weights.wTakeoff;
      }
    } else if (rep.state === "launch" && !wasRepelled) {
      const postRep = postMyPieces.find((p) => p.id === rep.id);
      if (postRep && postRep.state !== "launch") {
        // Leaving launch pad onto active track starts racing & frees launch pad
        score += 6;
      }
    }

    // 6. Focus bonus on top `neededPieces` runners (piecesToWin optimization)
    if (isMaster && move.kind !== "takeoff" && !sufferedSuicideOrRepel) {
      const postRep = postMyPieces.find((p) => p.id === rep.id);
      if (topIds.has(rep.id) && postRep && postRep.relStep > rep.relStep) {
        const gain = postRep.relStep - rep.relStep;
        const focusMult = rules.piecesToWin <= 2 ? 0.55 : rules.piecesToWin === 3 ? 0.35 : 0.2;
        score += gain * focusMult * weights.wLead;
      }
    }

    // 7. Threat Map Delta
    // CRITICAL: Never reward dying/repelled back to hangar as "threat risk dropped to 0"!
    if (!tornadoHit && !wasRepelled) {
      const postTopIds = new Set(
        [...postMyPieces]
          .filter((p) => p.state === "launch" || p.state === "track" || p.state === "home")
          .sort((a, b) => b.relStep - a.relStep)
          .slice(0, Math.max(1, rules.piecesToWin - newGoals))
          .map((p) => p.id)
      );
      const postRisk = evaluateBoardRisk(
        sim.pieces,
        colorIdx,
        rules,
        activeOpponents,
        hangarCost,
        postTopIds,
        isMaster,
        extraTurnRiskDiscount
      );
      const riskDelta = postRisk - preRisk;
      // For negative-trade mutual kills, don't let losing our piece look like a "safety gain"
      if (sufferedSuicideOrRepel && riskDelta < 0) {
        // Skip artificial risk-drop credit
      } else {
        score -= riskDelta * weights.wThreat;
      }
    }

    // 8. Stack, Roadblock & Split Tactics (Master)
    if (isMaster && rules.stackEnabled && move.kind !== "takeoff" && !tornadoHit) {
      const postRep = postMyPieces.find((p) => p.id === rep.id);
      if (postRep && postRep.state === "track") {
        const destRing = relStepToRingIndex(colorIdx, postRep.relStep);
        const alliesAtDest = postMyPieces.filter(
          (p) => p.state === "track" && relStepToRingIndex(colorIdx, p.relStep) === destRing
        ).length;

        // Did we just form or grow a friendly stack?
        const wasOnSameRing =
          rep.state === "track" && relStepToRingIndex(colorIdx, rep.relStep) === destRing;
        if (!wasOnSameRing && alliesAtDest >= 2) {
          let stackBonus = 0;
          if (rules.stackCombat === "majority_or_mutual") stackBonus += 14;
          else if (rules.stackCombat === "peel_one") stackBonus += 8;
          else if (rules.stackCombat === "mutual_destroy") stackBonus += 2;
          else stackBonus -= 5; // attacker_wins_all punishes stacking!

          if (rules.stackRoadblock) {
            stackBonus += 12;
            // Extra blockade bonus if enemy runners are 1..12 steps behind this tile
            for (const e of enemyTrackSteps) {
              const eRelAtDest = ringIndexToRelStep(e.colorIdx, destRing);
              if (eRelAtDest !== null && eRelAtDest > e.relStep && eRelAtDest - e.relStep <= 10) {
                stackBonus += 5 + (e.relStep >= 32 ? 4 : 0);
              }
            }
          }

          // Penalty when stacking cripples mobility (together_only + no jump/fly)
          if (rules.stackMovePolicy === "together_only" && (!rules.stackCanJump || !rules.stackCanFly)) {
            stackBonus -= 10;
          }

          score += stackBonus * weights.wBlockade;
        }
      }

      // Splitting a stack: slight penalty if it breaks a good defensive wall unnecessarily,
      // unless threat map / exact_only / tornado delta already justifies splitting!
      if (move.kind === "split_stack" && rules.stackRoadblock) {
        score -= 4 * weights.wBlockade;
      }
    }

    // 9. Endgame & exact_only Dead-Zone Optimization (Master)
    if (isMaster && rules.overshootRule === "exact_only") {
      const postRep = postMyPieces.find((p) => p.id === rep.id);
      if (postRep && postRep.state === "home") {
        // Count duplicates in home[0..4] (51..55)
        const sameCellCount = postMyPieces.filter(
          (p) => p.state === "home" && p.relStep === postRep.relStep
        ).length;
        if (sameCellCount >= 2) {
          score -= 10; // Spread remainders so more dice faces yield legal finishes!
        }
        // Moving deeper inside 51..55 without finishing shrinks legal faces (6-step solo ETW unchanged)
        if (rep.state === "home" && postRep.relStep > rep.relStep && postRep.relStep < 56) {
          score -= (postRep.relStep - rep.relStep) * 1.6;
        }
      }
    }

    // 10. Tornado Drift Proximity Caution (Master)
    if (isMaster && rules.tornado.enabled && rules.tornado.driftPerRound > 0 && !tornadoHit) {
      const postRep = postMyPieces.find((p) => p.id === rep.id);
      if (postRep && postRep.state === "track") {
        const destRing = relStepToRingIndex(colorIdx, postRep.relStep);
        for (const t of tornados) {
          const rawDist = Math.abs(destRing - t.ringIndex);
          const ringDist = Math.min(rawDist, 52 - rawDist);
          if (ringDist >= 1 && ringDist <= rules.tornado.driftPerRound) {
            const evIfHit = evaluateTornadoEV(
              colorIdx,
              t,
              postRep.relStep,
              move.pieceIds.length,
              sim.pieces,
              rules,
              tornados,
              hangarCost
            );
            if (evIfHit < 0) {
              // Rough drift probability ~ 0.18 * (driftPerRound - dist + 1)
              score += evIfHit * 0.16;
            }
          }
        }
      }
    }

    // 11. Three-Sixes Penalty Risk (consecutiveSixes === 2)
    if (isMaster && consecutiveSixes >= 2 && rules.extraRollOnSix && rules.threeSixesPenalty !== "none") {
      const postRep = postMyPieces.find((p) => p.id === move.pieceIds[0]);
      if (rules.threeSixesPenalty === "return_last_piece") {
        const newLastLoss =
          postRep && postRep.state !== "goal" && postRep.state !== "hangar"
            ? getPieceLossValue(postRep.relStep, postRep.state, hangarCost, topIds.has(postRep.id))
            : 0;
        // Moving a cheap piece or reaching goal shields any high-progress previous runner!
        const saved = oldLastLoss - newLastLoss;
        score += (1 / 6) * saved * 1.85;
      } else if (rules.threeSixesPenalty === "return_all_pieces") {
        if (goalsGained > 0) {
          score += 22 * goalsGained; // Escapes 1/6 board wipe!
        }
      }
    }

    // 12. Bounce slight friction if not already reflected
    if (move.willBounce && !sufferedSuicideOrRepel) {
      score -= 2.5;
    }

    // 13. Deterministic tiny tiebreaker (prefer further piece slightly)
    score += rep.relStep * 0.01;

    evaluated.push({
      move,
      score,
      immediateWin,
      isRepelledSuicide: wasRepelled
    });
  }

  if (evaluated.length === 0) return moves[0];

  // Hard guardrail 1: always take an immediate winning move
  const winners = evaluated.filter((e) => e.immediateWin);
  if (winners.length > 0) {
    winners.sort((a, b) => b.score - a.score);
    return winners[0].move;
  }

  // Hard guardrail 2: even at lower strength, refuse voluntary repelled suicide if a safe move exists
  const nonSuicidal = evaluated.filter((e) => !e.isRepelledSuicide);
  const pool = nonSuicidal.length > 0 ? nonSuicidal : evaluated;

  if (strength >= 100) {
    pool.sort((a, b) => b.score - a.score);
    return pool[0].move;
  }

  const noiseAmp = ((100 - strength) / 100) * 65;
  let picked = pool[0].move;
  let bestNoisyScore = -Infinity;
  for (const entry of pool) {
    const noisyScore = entry.score + (rng() * 2 - 1) * noiseAmp;
    if (noisyScore > bestNoisyScore) {
      bestNoisyScore = noisyScore;
      picked = entry.move;
    }
  }
  return picked;
}
