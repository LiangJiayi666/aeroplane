import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  getFlightShortcut,
  relStepToRingIndex,
  ringIndexToRelStep
} from "../shared/board.js";
import type {
  ActiveTornado,
  AnimationEvent,
  ColorIdx,
  Piece,
  RulesConfig,
  TableState,
  WireTableState
} from "../shared/types.js";
import { GameTable, rollCryptoDice } from "./gameTable.js";
import { formatMatchRecordTxt } from "./historyStore.js";
import {
  cloneRules,
  getDefaultPreset,
  loadLastRules,
  sanitizeRules,
  saveLastRules,
  type PersistedSeatConfig
} from "./presetsStore.js";
import {
  chooseAiMove,
  chooseMasterAiMove,
  computeLegalMoves,
  createInitialPieces,
  executeMove,
  resolveCombatOnTrack
} from "./rulesEngine.js";
import {
  initGameTornados,
  onRoundAdvance,
  resolveTornadoTrigger
} from "./tornadoEngine.js";

type RulesPatch = Omit<Partial<RulesConfig>, "tornado"> & {
  tornado?: Partial<RulesConfig["tornado"]>;
};

function baseRules(patch?: RulesPatch): RulesConfig {
  const def = cloneRules(getDefaultPreset().rules);
  if (!patch) return def;
  return {
    ...def,
    ...patch,
    tornado: patch.tornado ? { ...def.tornado, ...patch.tornado } : def.tornado
  };
}

function makePiece(
  colorIdx: ColorIdx,
  pieceIndex: number,
  state: Piece["state"],
  relStep: number
): Piece {
  const keys = ["red", "yellow", "blue", "green"];
  return {
    id: `${keys[colorIdx]}_${pieceIndex}`,
    colorIdx,
    pieceIndex,
    state,
    relStep
  };
}

function assertNoEnemyCoexistence(pieces: Piece[]): void {
  const colorsByRing = new Map<number, Set<ColorIdx>>();
  for (const p of pieces) {
    if (p.state !== "track") continue;
    const ri = relStepToRingIndex(p.colorIdx, p.relStep);
    const set = colorsByRing.get(ri) ?? new Set<ColorIdx>();
    set.add(p.colorIdx);
    colorsByRing.set(ri, set);
  }
  for (const [ri, colors] of colorsByRing.entries()) {
    assert.ok(colors.size <= 1, `Ring ${ri} has multiple enemy colors: ${Array.from(colors)}`);
  }
}

// ===== 1. Takeoff rolls =====
test("takeoff rolls: [6], [5,6], [2,4,6]", () => {
  const pieces = createInitialPieces(baseRules({ startingOnLaunch: 0 }), [0, 2]);

  const r6 = baseRules({ takeoffRolls: [6] });
  assert.equal(computeLegalMoves(pieces, 0, 5, r6, []).length, 0);
  const r6Moves = computeLegalMoves(pieces, 0, 6, r6, []);
  assert.equal(r6Moves.length, 4);
  assert.ok(r6Moves.every((m) => m.kind === "takeoff"));

  const r56 = baseRules({ takeoffRolls: [5, 6] });
  assert.equal(computeLegalMoves(pieces, 0, 4, r56, []).length, 0);
  assert.equal(computeLegalMoves(pieces, 0, 5, r56, []).length, 4);
  assert.equal(computeLegalMoves(pieces, 0, 6, r56, []).length, 4);

  const rEven = baseRules({ takeoffRolls: [2, 4, 6] });
  for (const d of [1, 3, 5]) {
    assert.equal(computeLegalMoves(pieces, 0, d, rEven, []).length, 0);
  }
  for (const d of [2, 4, 6]) {
    assert.equal(computeLegalMoves(pieces, 0, d, rEven, []).length, 4);
  }
});

// ===== 2. Extra roll on 6 & 3-sixes penalties =====
test("gameTable: extra roll on 6 and 3-sixes penalties (cancel_turn & return_last_piece)", () => {
  const origRandom = Math.random;
  try {
    // Force roll = 6 (floor(0.95 * 6) + 1 = 6)
    Math.random = () => 0.95;

    for (const penalty of ["cancel_turn", "return_last_piece", "return_all_pieces"] as const) {
      const emittedEvents: AnimationEvent[] = [];
      const table = new GameTable(
        {
          emitState: () => {},
          emitGameEvents: (p) => emittedEvents.push(...p.events),
          emitRulesChanged: () => {},
          emitError: () => {}
        },
        { persistRules: false, rollDice: () => 6 }
      );

      table.onConnect("s1", "tok_red_1", "酒红方玩家");
      table.onConnect("s2", "tok_blue_1", "紫蓝方玩家");
      table.onSeatClaim("s1", 0);
      table.onSeatClaim("s2", 2);
      table.onRulesUpdate("s1", {
        threeSixesPenalty: penalty,
        extraRollOnSix: true,
        startingOnLaunch: 1
      });
      table.onSeatReady("s1", true);
      table.onSeatReady("s2", true);
      table.onGameStart("s1");

      // Roll 1 (6) -> move red_0 from launch(0) to 6 (jumps to 10), extraTurn=true
      table.onGameRoll("s1");
      const m1 = table.getState().legalMoves[0];
      assert.ok(m1);
      table.onGameMove("s1", m1.moveId);
      table.onAnimDone("s1");
      table.onAnimDone("s2");
      assert.equal(table.getState().activeColorIdx, 0, "Should get extra roll after first 6");

      // Roll 2 (6) -> take off another plane if return_all_pieces so 2 planes are out!
      table.onGameRoll("s1");
      const m2List = table.getState().legalMoves;
      const m2 =
        penalty === "return_all_pieces"
          ? (m2List.find((m) => m.kind === "takeoff") ?? m2List[0])
          : m2List[0];
      assert.ok(m2);
      table.onGameMove("s1", m2.moveId);
      table.onAnimDone("s1");
      table.onAnimDone("s2");
      assert.equal(table.getState().activeColorIdx, 0, "Should get extra roll after second 6");

      // Roll 3 (6) -> triggers 3-sixes penalty!
      table.onGameRoll("s1");
      const penaltyEv = emittedEvents.find((e) => e.type === "THREE_SIX_PENALTY");
      assert.ok(penaltyEv && penaltyEv.type === "THREE_SIX_PENALTY");
      assert.equal(penaltyEv.penalty, penalty);

      if (penalty === "return_last_piece") {
        assert.ok(penaltyEv.returnedPieceId, "Should return last moved piece to hangar");
        const returned = table.getState().pieces.find((p) => p.id === penaltyEv.returnedPieceId);
        assert.equal(returned?.state, "hangar");
      } else if (penalty === "return_all_pieces") {
        assert.equal(penaltyEv.returnedPieces?.length, 3, "Should return all 3 out pieces (1 starting + 2 takeoffs) to hangar");
        const redPieces = table.getState().pieces.filter((p) => p.colorIdx === 0);
        assert.ok(redPieces.every((p) => p.state === "hangar"));
      } else {
        assert.equal(penaltyEv.returnedPieceId, undefined);
      }

      table.onAnimDone("s1");
      table.onAnimDone("s2");
      assert.equal(table.getState().activeColorIdx, 2, "Turn should pass to blue after 3 sixes");
    }
  } finally {
    Math.random = origRandom;
  }
});

// ===== 3. Jump, Flight, Jump-then-fly, Fly-then-jump, Stop at 50, Air capture =====
test("jump (+4) on own color tile", () => {
  const rules = baseRules();
  const pieces = [makePiece(0, 0, "track", 4)];
  const moves = computeLegalMoves(pieces, 0, 2, rules, []);
  assert.equal(moves[0].willJump, true);
  assert.equal(moves[0].willFly, false);
  const res = executeMove(pieces, moves[0], 2, rules, []);
  assert.equal(res.pieces[0].relStep, 10);
});

test("flight (18 -> 30) with air capture on opposite home[2]", () => {
  const rules = baseRules({ allowFlyThenJump: false, enableAirCapture: true });
  const shortcut = getFlightShortcut(0);
  // Blue piece sitting on home_2_2 (relStep = 53)
  const pieces = [
    makePiece(0, 0, "track", 16),
    makePiece(shortcut.crossColor, 0, "home", 51 + shortcut.crossHomeIndex)
  ];
  const moves = computeLegalMoves(pieces, 0, 2, rules, []);
  assert.equal(moves[0].willFly, true);
  assert.equal(moves[0].willCapture, true);
  const res = executeMove(pieces, moves[0], 2, rules, []);
  assert.equal(res.pieces[0].relStep, 30);
  assert.equal(res.pieces[1].state, "hangar");
  const airEv = res.events.find((e) => e.type === "CAPTURE" && e.isAirCapture);
  assert.ok(airEv);
});

test("jump-then-fly (14 -> 18 -> 30) and flag toggle", () => {
  const pieces = [makePiece(0, 0, "track", 12)];

  const onRules = baseRules({ allowJumpThenFly: true });
  const resOn = executeMove(pieces, { pieceIds: ["red_0"], kind: "move" }, 2, onRules, []);
  assert.equal(resOn.jumped, true);
  assert.equal(resOn.flew, true);
  assert.equal(resOn.pieces[0].relStep, 30);

  const offRules = baseRules({ allowJumpThenFly: false });
  const resOff = executeMove(pieces, { pieceIds: ["red_0"], kind: "move" }, 2, offRules, []);
  assert.equal(resOff.jumped, true);
  assert.equal(resOff.flew, false);
  assert.equal(resOff.pieces[0].relStep, 18);
});

test("fly-then-jump (18 -> 30 -> 34) and flag toggle", () => {
  const pieces = [makePiece(0, 0, "track", 16)];

  const onRules = baseRules({ allowFlyThenJump: true });
  const resOn = executeMove(pieces, { pieceIds: ["red_0"], kind: "move" }, 2, onRules, []);
  assert.equal(resOn.flew, true);
  assert.equal(resOn.jumped, true);
  assert.equal(resOn.pieces[0].relStep, 34);

  const offRules = baseRules({ allowFlyThenJump: false });
  const resOff = executeMove(pieces, { pieceIds: ["red_0"], kind: "move" }, 2, offRules, []);
  assert.equal(resOff.flew, true);
  assert.equal(resOff.jumped, false);
  assert.equal(resOff.pieces[0].relStep, 30);
});

test("stop at home entrance (50) — never jump past 50", () => {
  const rules = baseRules();
  const pieces = [makePiece(0, 0, "track", 48)];
  const moves = computeLegalMoves(pieces, 0, 2, rules, []);
  assert.equal(moves[0].willJump, false);
  const res = executeMove(pieces, moves[0], 2, rules, []);
  assert.equal(res.pieces[0].relStep, 50);
  assert.equal(res.pieces[0].state, "track");
});

// ===== 4. Orthogonal stacking & combat rules =====
test("stacking disabled: ignores stack and captures normally", () => {
  const rules = baseRules({ stackEnabled: false });
  const ring = relStepToRingIndex(0, 5);
  const blueRel = ringIndexToRelStep(2, ring)!;
  const pieces = [
    makePiece(0, 0, "track", 3),
    makePiece(0, 1, "track", 3),
    makePiece(2, 0, "track", blueRel),
    makePiece(2, 1, "track", blueRel)
  ];
  const moves = computeLegalMoves(pieces, 0, 2, rules, []);
  assert.ok(moves.every((m) => m.kind === "move"));
  const res = executeMove(pieces, moves[0], 2, rules, []);
  assert.equal(res.pieces[0].relStep, 5);
  assert.equal(res.pieces[2].state, "hangar");
  assert.equal(res.pieces[3].state, "hangar");
  assertNoEnemyCoexistence(res.pieces);
});

test("stacking combat variants (majority_or_mutual, mutual_destroy, peel_one, attacker_wins_all)", () => {
  const ring = relStepToRingIndex(0, 5);
  const blueRel = ringIndexToRelStep(2, ring)!;

  // majority_or_mutual: 2 vs 2 => mutual destroy
  {
    const rules = baseRules({ stackEnabled: true, stackCombat: "majority_or_mutual" });
    const pieces = [
      makePiece(0, 0, "track", 5),
      makePiece(0, 1, "track", 5),
      makePiece(2, 0, "track", blueRel),
      makePiece(2, 1, "track", blueRel)
    ];
    const combat = resolveCombatOnTrack([pieces[0], pieces[1]], pieces, rules);
    assert.equal(combat.attackerSurvived, false);
    assert.ok(pieces.every((p) => p.state === "hangar"));
    assertNoEnemyCoexistence(pieces);
  }

  // majority_or_mutual: 3 vs 2 => attackers win
  {
    const rules = baseRules({ stackEnabled: true, stackCombat: "majority_or_mutual" });
    const pieces = [
      makePiece(0, 0, "track", 5),
      makePiece(0, 1, "track", 5),
      makePiece(0, 2, "track", 5),
      makePiece(2, 0, "track", blueRel),
      makePiece(2, 1, "track", blueRel)
    ];
    const combat = resolveCombatOnTrack([pieces[0], pieces[1], pieces[2]], pieces, rules);
    assert.equal(combat.attackerSurvived, true);
    assert.equal(pieces[3].state, "hangar");
    assert.equal(pieces[4].state, "hangar");
    assertNoEnemyCoexistence(pieces);
  }

  // majority_or_mutual: 1 vs 2 => defending stack wins; ONLY attacker returns to hangar!
  {
    const rules = baseRules({ stackEnabled: true, stackCombat: "majority_or_mutual" });
    const pieces = [
      makePiece(0, 0, "track", 5),
      makePiece(2, 0, "track", blueRel),
      makePiece(2, 1, "track", blueRel)
    ];
    const combat = resolveCombatOnTrack([pieces[0]], pieces, rules);
    assert.equal(combat.attackerSurvived, false);
    assert.equal(pieces[0].state, "hangar");
    assert.equal(pieces[1].state, "track");
    assert.equal(pieces[2].state, "track");
    const capEv = combat.events.find((e) => e.type === "CAPTURE");
    assert.ok(capEv && capEv.type === "CAPTURE" && capEv.repelled === true);
    assertNoEnemyCoexistence(pieces);
  }

  // majority_or_mutual: 2 vs 3 => defending stack wins; BOTH attackers return to hangar!
  {
    const rules = baseRules({ stackEnabled: true, stackCombat: "majority_or_mutual" });
    const pieces = [
      makePiece(0, 0, "track", 5),
      makePiece(0, 1, "track", 5),
      makePiece(2, 0, "track", blueRel),
      makePiece(2, 1, "track", blueRel),
      makePiece(2, 2, "track", blueRel)
    ];
    const combat = resolveCombatOnTrack([pieces[0], pieces[1]], pieces, rules);
    assert.equal(combat.attackerSurvived, false);
    assert.equal(pieces[0].state, "hangar");
    assert.equal(pieces[1].state, "hangar");
    assert.equal(pieces[2].state, "track");
    assert.equal(pieces[3].state, "track");
    assert.equal(pieces[4].state, "track");
    const capEv = combat.events.find((e) => e.type === "CAPTURE");
    assert.ok(capEv && capEv.type === "CAPTURE" && capEv.repelled === true);
    assertNoEnemyCoexistence(pieces);
  }

  // mutual_destroy: 3 vs 2 => both destroyed
  {
    const rules = baseRules({ stackEnabled: true, stackCombat: "mutual_destroy" });
    const pieces = [
      makePiece(0, 0, "track", 5),
      makePiece(0, 1, "track", 5),
      makePiece(0, 2, "track", 5),
      makePiece(2, 0, "track", blueRel),
      makePiece(2, 1, "track", blueRel)
    ];
    const combat = resolveCombatOnTrack([pieces[0], pieces[1], pieces[2]], pieces, rules);
    assert.equal(combat.attackerSurvived, false);
    assert.ok(pieces.every((p) => p.state === "hangar"));
    assertNoEnemyCoexistence(pieces);
  }

  // peel_one: 1 vs 2 => 1 defender peeled, 1 attacker returned, 1 defender remains (no coexistence!)
  {
    const rules = baseRules({ stackEnabled: true, stackCombat: "peel_one" });
    const pieces = [
      makePiece(0, 0, "track", 5),
      makePiece(2, 0, "track", blueRel),
      makePiece(2, 1, "track", blueRel)
    ];
    const combat = resolveCombatOnTrack([pieces[0]], pieces, rules);
    assert.equal(combat.attackerSurvived, false);
    assert.equal(pieces[0].state, "hangar");
    const blueAlive = pieces.filter((p) => p.colorIdx === 2 && p.state === "track");
    assert.equal(blueAlive.length, 1);
    assertNoEnemyCoexistence(pieces);
  }

  // attacker_wins_all: 1 vs 2 => attacker wins and captures whole stack
  {
    const rules = baseRules({ stackEnabled: true, stackCombat: "attacker_wins_all" });
    const pieces = [
      makePiece(0, 0, "track", 5),
      makePiece(2, 0, "track", blueRel),
      makePiece(2, 1, "track", blueRel)
    ];
    const combat = resolveCombatOnTrack([pieces[0]], pieces, rules);
    assert.equal(combat.attackerSurvived, true);
    assert.equal(pieces[0].state, "track");
    assert.equal(pieces[1].state, "hangar");
    assert.equal(pieces[2].state, "hangar");
    assertNoEnemyCoexistence(pieces);
  }
});

test("stackMovePolicy controls both, together_only, and single_only", () => {
  const pieces = [makePiece(0, 0, "track", 5), makePiece(0, 1, "track", 5)];

  const both = computeLegalMoves(pieces, 0, 3, baseRules({ stackEnabled: true, stackMovePolicy: "both" }), []);
  assert.ok(both.some((m) => m.kind === "move_stack"));
  assert.ok(both.some((m) => m.kind === "split_stack"));

  const together = computeLegalMoves(pieces, 0, 3, baseRules({ stackEnabled: true, stackMovePolicy: "together_only" }), []);
  assert.ok(together.some((m) => m.kind === "move_stack"));
  assert.ok(!together.some((m) => m.kind === "split_stack"));

  const single = computeLegalMoves(pieces, 0, 3, baseRules({ stackEnabled: true, stackMovePolicy: "single_only" }), []);
  assert.ok(single.every((m) => m.kind === "move"));
  assert.equal(single.length, 2);
});

test("stackRoadblock: roll 4 visits 4->5->4->3; exact roll 2 engages combat", () => {
  const blockRing = relStepToRingIndex(0, 5);
  const blueRel = ringIndexToRelStep(2, blockRing)!;
  const pieces = [
    makePiece(0, 0, "track", 3),
    makePiece(0, 1, "track", 3),
    makePiece(2, 0, "track", blueRel),
    makePiece(2, 1, "track", blueRel)
  ];

  // Combined mode: wall + split + majority_or_mutual
  const comboRules = baseRules({
    stackEnabled: true,
    stackMovePolicy: "both",
    stackRoadblock: true,
    stackCombat: "majority_or_mutual"
  });
  const comboMoves = computeLegalMoves(pieces, 0, 4, comboRules, []);
  assert.ok(comboMoves.some((m) => m.kind === "move_stack"));
  assert.ok(comboMoves.some((m) => m.kind === "split_stack"));

  // Roll 4 from step 3 with wall at step 5 => visits 4 -> 5 -> 4 -> 3!
  const passRes = executeMove(pieces, { pieceIds: ["red_0"], kind: "move" }, 4, comboRules, []);
  assert.equal(passRes.bounced, true);
  assert.ok(passRes.events.some((e) => e.type === "BOUNCE_STEP" && e.reason === "roadblock"));
  const stepTargets = passRes.events
    .filter((e): e is Extract<AnimationEvent, { type: "STEP" | "BOUNCE_STEP" }> => e.type === "STEP" || e.type === "BOUNCE_STEP")
    .map((e) => e.toNodeId);
  assert.deepEqual(stepTargets, [
    `ring_${relStepToRingIndex(0, 4)}`,
    `ring_${relStepToRingIndex(0, 5)}`,
    `ring_${relStepToRingIndex(0, 4)}`,
    `ring_${relStepToRingIndex(0, 3)}`
  ]);
  assert.equal(passRes.pieces[0].relStep, 3);
  assertNoEnemyCoexistence(passRes.pieces);

  // Roll 2 from step 3 lands exactly on step 5 => MUST engage combat!
  const landRes = executeMove(pieces, { pieceIds: ["red_0", "red_1"], kind: "move_stack" }, 2, comboRules, []);
  assert.equal(landRes.bounced, false);
  assert.ok(landRes.captured);
  assertNoEnemyCoexistence(landRes.pieces);

  // Edge case: step 1 with wall at step 2, roll 4 => bounces cleanly back to step 1 without no-op bounce
  const wall2Ring = relStepToRingIndex(0, 2);
  const edgePieces = [
    makePiece(0, 0, "track", 1),
    makePiece(2, 0, "track", ringIndexToRelStep(2, wall2Ring)!),
    makePiece(2, 1, "track", ringIndexToRelStep(2, wall2Ring)!)
  ];
  const edgeRes = executeMove(edgePieces, { pieceIds: ["red_0"], kind: "move" }, 4, comboRules, []);
  assert.equal(edgeRes.bounced, true);
  assert.equal(edgeRes.pieces[0].relStep, 1);
  assertNoEnemyCoexistence(edgeRes.pieces);
});

// ===== 5. Overshoot modes =====
test("overshoot modes: bounce, exact_only, win_anyway", () => {
  const pieces = [makePiece(0, 0, "home", 54)]; // 2 steps from goal (56)

  // bounce: roll 5 -> 55, 56, 55, 54, 53
  const bRules = baseRules({ overshootRule: "bounce" });
  const bMove = computeLegalMoves(pieces, 0, 5, bRules, [])[0];
  assert.equal(bMove.willBounce, true);
  const bRes = executeMove(pieces, bMove, 5, bRules, []);
  assert.equal(bRes.pieces[0].relStep, 53);
  assert.equal(bRes.pieces[0].state, "home");

  // exact_only: roll 5 => illegal
  const eRules = baseRules({ overshootRule: "exact_only" });
  assert.equal(computeLegalMoves(pieces, 0, 5, eRules, []).length, 0);
  assert.equal(computeLegalMoves(pieces, 0, 2, eRules, []).length, 1);

  // win_anyway: roll 5 => goal
  const wRules = baseRules({ overshootRule: "win_anyway" });
  const wMove = computeLegalMoves(pieces, 0, 5, wRules, [])[0];
  assert.equal(wMove.willGoal, true);
  const wRes = executeMove(pieces, wMove, 5, wRules, []);
  assert.equal(wRes.pieces[0].state, "goal");
  assert.equal(wRes.pieces[0].relStep, 56);
});

// ===== 6. Tornado engine =====
test("tornado init, expire, drift, spawn (fixed_rounds, probability) and immediate blow", () => {
  const cfg = baseRules({
    tornado: {
      enabled: true,
      spawnMode: "fixed_rounds",
      spawnIntervalMin: 1,
      spawnIntervalMax: 1,
      initialCount: 2,
      maxActive: 2,
      durationMode: "fixed",
      durationMin: 2,
      durationMax: 2,
      driftPerRound: 1,
      allowSpawnOnOccupied: true,
      avoidSpecialTiles: false,
      effect: "back_to_hangar"
    }
  });

  const pieces = [makePiece(0, 0, "track", 5)];
  const init = initGameTornados(cfg.tornado, pieces, () => 0.1);
  assert.equal(init.tornados.length, 2);
  assert.equal(init.tornados[0].source, "initial");

  // Round 1 advance: remaining 2 -> 1, drift should happen
  const r1 = onRoundAdvance(cfg, init.tornados, pieces, init.tracker, () => 0.9);
  assert.ok(r1.events.some((e) => e.type === "TORNADO_DRIFT"));
  assert.equal(r1.events.some((e) => e.type === "TORNADO_EXPIRE"), false);

  // Round 2 advance: remaining 1 -> 0 (expire!) then spawn new one
  const r2 = onRoundAdvance(cfg, r1.tornados, pieces, r1.tracker, () => 0.0);
  assert.ok(r2.events.some((e) => e.type === "TORNADO_EXPIRE"));
  assert.ok(r2.events.some((e) => e.type === "TORNADO_SPAWN"));
  assert.ok(r2.tornados.length <= cfg.tornado.maxActive);
});

test("tornado probability spawn & allowSpawnOnOccupied immediate blow", () => {
  const rules = baseRules({
    tornado: {
      enabled: true,
      spawnMode: "probability",
      spawnProbability: 100,
      maxActive: 1,
      durationMode: "permanent",
      driftPerRound: 0,
      allowSpawnOnOccupied: true,
      avoidSpecialTiles: false,
      effect: "back_to_hangar"
    }
  });
  // Place a piece on ring 0
  const pieces = [makePiece(0, 0, "track", 1)];
  // rng = 0 picks ring 0 (occupied!)
  const adv = onRoundAdvance(rules, [], pieces, { nextSpawnInRounds: null }, () => 0.0);
  assert.ok(adv.events.some((e) => e.type === "TORNADO_SPAWN"));
  assert.ok(adv.events.some((e) => e.type === "TORNADO_TRIGGER"));
  assert.equal(pieces[0].state, "hangar");
});

test("tornado pass vs land trigger", () => {
  const ring3 = relStepToRingIndex(0, 3);
  const tornados: ActiveTornado[] = [
    { id: "t1", ringIndex: ring3, remainingRounds: null, source: "initial" }
  ];
  const pieces = [makePiece(0, 0, "track", 1)];

  const landRules = baseRules({
    tornado: { enabled: true, triggerOn: "land", effect: "back_to_hangar" }
  });
  const resLand = executeMove(pieces, { pieceIds: ["red_0"], kind: "move" }, 4, landRules, tornados);
  assert.equal(resLand.hitTornado, false);
  assert.equal(resLand.pieces[0].relStep, 5);

  const passRules = baseRules({
    tornado: { enabled: true, triggerOn: "pass", effect: "back_to_hangar" }
  });
  const resPass = executeMove(pieces, { pieceIds: ["red_0"], kind: "move" }, 4, passRules, tornados);
  assert.equal(resPass.hitTornado, true);
  assert.equal(resPass.pieces[0].state, "hangar");
});

test("tornado random_ring stays valid for color & excludes current ring", () => {
  const curRing = relStepToRingIndex(0, 10);
  const t: ActiveTornado = { id: "t_rand", ringIndex: curRing, remainingRounds: null, source: "initial" };
  const rules = baseRules({
    tornado: { enabled: true, effect: "random_ring", consumeOnTrigger: true }
  });

  for (let i = 0; i < 30; i++) {
    const pieces = [makePiece(0, 0, "track", 10)];
    const tornados = [{ ...t }];
    const evs = resolveTornadoTrigger(tornados[0], [pieces[0]], pieces, tornados, rules, () => i / 30);
    assert.equal(tornados.length, 0, "consumeOnTrigger should remove tornado");
    assert.equal(evs[0].type, "TORNADO_TRIGGER");
    const newRing = relStepToRingIndex(0, pieces[0].relStep);
    assert.notEqual(newRing, curRing);
    assert.notEqual(ringIndexToRelStep(0, newRing), null);
  }
});

test("tornado stackReaction: scatter_all, move_together, peel_one", () => {
  const curRing = relStepToRingIndex(0, 12);
  const t: ActiveTornado = { id: "t_stack", ringIndex: curRing, remainingRounds: null, source: "initial" };

  // move_together
  {
    const rules = baseRules({
      tornado: { enabled: true, effect: "random_ring", stackReaction: "move_together" }
    });
    const pieces = [makePiece(0, 0, "track", 12), makePiece(0, 1, "track", 12)];
    let call = 0;
    resolveTornadoTrigger(t, pieces, pieces, [{ ...t }], rules, () => (call++ % 2 === 0 ? 0.1 : 0.9));
    assert.equal(pieces[0].relStep, pieces[1].relStep);
  }

  // scatter_all
  {
    const rules = baseRules({
      tornado: { enabled: true, effect: "random_ring", stackReaction: "scatter_all" }
    });
    const pieces = [makePiece(0, 0, "track", 12), makePiece(0, 1, "track", 12)];
    let call = 0;
    resolveTornadoTrigger(t, pieces, pieces, [{ ...t }], rules, () => (call++ % 2 === 0 ? 0.1 : 0.9));
    assert.notEqual(pieces[0].relStep, pieces[1].relStep);
  }

  // peel_one
  {
    const rules = baseRules({
      tornado: { enabled: true, effect: "back_to_hangar", stackReaction: "peel_one" }
    });
    const pieces = [makePiece(0, 0, "track", 12), makePiece(0, 1, "track", 12)];
    resolveTornadoTrigger(t, pieces, pieces, [{ ...t }], rules);
    const inHangar = pieces.filter((p) => p.state === "hangar");
    const onTrack = pieces.filter((p) => p.state === "track");
    assert.equal(inHangar.length, 1);
    assert.equal(onTrack.length, 1);
  }
});

test("tornado chain depth is strictly capped at 3", () => {
  const tornados: ActiveTornado[] = [
    { id: "t1", ringIndex: 5, remainingRounds: null, source: "initial" },
    { id: "t2", ringIndex: 4, remainingRounds: null, source: "initial" },
    { id: "t3", ringIndex: 3, remainingRounds: null, source: "initial" },
    { id: "t4", ringIndex: 2, remainingRounds: null, source: "initial" },
    { id: "t5", ringIndex: 1, remainingRounds: null, source: "initial" }
  ];
  const rules = baseRules({
    tornado: {
      enabled: true,
      effect: "retreat_range",
      retreatMin: 1,
      retreatMax: 1,
      consumeOnTrigger: false,
      triggerLandingEffects: true
    }
  });
  // For red (color 0): relStep 6 -> ring 5, relStep 5 -> ring 4, ... relStep 2 -> ring 1
  const pieces = [makePiece(0, 0, "track", 6)];
  const evs = resolveTornadoTrigger(tornados[0], [pieces[0]], pieces, tornados, rules, () => 0.0, 0);
  const triggers = evs.filter((e) => e.type === "TORNADO_TRIGGER");
  // depth 0 (t1) -> depth 1 (t2) -> depth 2 (t3) -> depth 3 (t4), stops before depth 4 (t5)!
  assert.equal(triggers.length, 4);
  assert.equal(pieces[0].relStep, 2);
});

test("seat autoPlay enables AI takeover mid-game and restores manual control", async () => {
  const errors: string[] = [];
  const emittedEvents: AnimationEvent[] = [];
  const table = new GameTable(
    {
      emitState: () => {},
      emitGameEvents: (payload) => {
        emittedEvents.push(...payload.events);
      },
      emitRulesChanged: () => {},
      emitError: (_socketId, message) => {
        errors.push(message);
      }
    },
    { persistRules: false, rollDice: () => 6 }
  );

  table.onConnect("s1", "tok1", "玩家A");
  table.onConnect("s2", "tok2", "玩家B");
  table.onSeatClaim("s1", 0);
  table.onSeatClaim("s2", 2);
  table.onRulesUpdate("s1", { animationSpeed: "fast" }, "加速动画");
  table.onSeatReady("s1", true);
  table.onSeatReady("s2", true);

  let st = table.getState();
  assert.equal(st.phase, "playing");
  assert.equal(st.activeColorIdx, 0);
  assert.equal(st.subPhase, "awaiting_roll");

  // Enable autoPlay for seat 0
  table.onSeatSetAutoPlay("s1", 0, true);
  st = table.getState();
  assert.equal(st.seats[0].mode, "human");
  assert.equal(st.seats[0].ownerToken, "tok1");
  assert.equal(st.seats[0].autoPlay, true);

  // Manual roll should be rejected while autoPlay is active
  table.onGameRoll("s1");
  assert.ok(errors.some((e) => e.includes("托管")));
  assert.equal(table.getState().subPhase, "awaiting_roll");

  // Cancel autoPlay immediately -> manual roll should succeed
  const errCountBefore = errors.length;
  table.onSeatSetAutoPlay("s1", 0, false);
  assert.equal(table.getState().seats[0].autoPlay, false);
  table.onGameRoll("s1");
  assert.equal(errors.length, errCountBefore);
  assert.notEqual(table.getState().lastRoll, null);

  // Re-enable autoPlay and verify AI progresses turn while keeping seat ownership
  const eventCountBefore = emittedEvents.length;
  const activeBefore = table.getState().activeColorIdx;
  const subBefore = table.getState().subPhase;
  table.onSeatSetAutoPlay("s1", 0, true);
  await new Promise((r) => setTimeout(r, 600));
  st = table.getState();
  const progressed =
    emittedEvents.length > eventCountBefore ||
    st.activeColorIdx !== activeBefore ||
    st.subPhase !== subBefore;
  assert.equal(progressed, true);
  assert.equal(st.seats[0].mode, "human");
  assert.equal(st.seats[0].ownerToken, "tok1");

  // Clean up timers so node:test exits promptly
  table.onRequestRestart("s1");
  table.onRespondRestart("s2", true);
});

test("winEndMode: first_winner vs play_until_last in 3-player game", () => {
  const origRandom = Math.random;
  try {
    // Roll 6 every turn so planes move rapidly and predictably
    Math.random = () => 0.95;

    for (const winEndMode of ["first_winner", "play_until_last"] as const) {
      const emittedEvents: AnimationEvent[] = [];
      const table = new GameTable(
        {
          emitState: () => {},
          emitGameEvents: (payload) => {
            emittedEvents.push(...payload.events);
          },
          emitRulesChanged: () => {},
          emitError: () => {}
        },
        { persistRules: false, rollDice: () => 6 }
      );

      const sockByColor: Record<number, string> = { 0: "s0", 1: "s1", 2: "s2" };
      table.onConnect("s0", "tok0", "砖红玩家");
      table.onConnect("s1", "tok1", "古铜玩家");
      table.onConnect("s2", "tok2", "雾蓝玩家");
      table.onSeatClaim("s0", 0);
      table.onSeatClaim("s1", 1);
      table.onSeatClaim("s2", 2);
      table.onRulesUpdate("s0", {
        piecesToWin: 2,
        startingOnLaunch: 1,
        overshootRule: "win_anyway",
        extraRollOnSix: false,
        threeSixesPenalty: "none",
        enableAirCapture: false,
        stackEnabled: false,
        winEndMode,
        tornado: { ...getDefaultPreset().rules.tornado, enabled: false }
      });
      table.onSeatReady("s0", true);
      table.onSeatReady("s1", true);
      table.onSeatReady("s2", true);

      // Flush initial TURN_CHANGE animation wait
      table.onAnimDone("s0");
      table.onAnimDone("s1");
      table.onAnimDone("s2");

      let sawFirstFinishContinuing = false;
      let finishedColorsAtFirstCheck: ColorIdx[] = [];

      for (let turn = 0; turn < 200; turn++) {
        const st = table.getState();
        if (st.phase === "finished") break;
        const c = st.activeColorIdx!;
        assert.ok(
          !st.rankings.includes(c),
          `Finished color ${c} must not receive another turn (mode=${winEndMode})`
        );

        const sock = sockByColor[c];
        table.onGameRoll(sock);
        const afterRoll = table.getState();
        if (afterRoll.subPhase === "awaiting_move" && afterRoll.legalMoves.length > 0) {
          const moves = afterRoll.legalMoves;
          const ownPieces = afterRoll.pieces.filter((p) => p.colorIdx === c);
          const outOrGoalCount = ownPieces.filter((p) => p.state !== "hangar").length;
          const stepOf = (pieceId: string) =>
            ownPieces.find((p) => p.id === pieceId)?.relStep ?? -2;

          let chosen = moves[0];
          if (c === 0) {
            // Seat 0: race straight to finish first
            if (outOrGoalCount < 2) {
              chosen =
                moves.find((m) => m.kind === "takeoff") ??
                [...moves].sort((a, b) => stepOf(b.pieceIds[0]) - stepOf(a.pieceIds[0]))[0];
            } else {
              chosen = [...moves].sort(
                (a, b) => stepOf(b.pieceIds[0]) - stepOf(a.pieceIds[0])
              )[0];
            }
          } else if (c === 1) {
            // Seat 1: take off a 2nd plane, then push furthest
            if (outOrGoalCount < 2) {
              chosen =
                moves.find((m) => m.kind === "takeoff") ??
                [...moves].sort((a, b) => stepOf(b.pieceIds[0]) - stepOf(a.pieceIds[0]))[0];
            } else {
              // Wait slightly behind seat 0 only if no takeoff left
              chosen = [...moves].sort(
                (a, b) => stepOf(a.pieceIds[0]) - stepOf(b.pieceIds[0])
              )[0];
            }
          } else {
            // Seat 2: always prefers takeoff first so it finishes last
            chosen =
              moves.find((m) => m.kind === "takeoff") ??
              [...moves].sort((a, b) => stepOf(a.pieceIds[0]) - stepOf(b.pieceIds[0]))[0];
          }
          table.onGameMove(sock, chosen.moveId);
        }

        const afterMove = table.getState();
        if (
          winEndMode === "play_until_last" &&
          afterMove.phase === "playing" &&
          afterMove.rankings.length === 1 &&
          !sawFirstFinishContinuing
        ) {
          sawFirstFinishContinuing = true;
          finishedColorsAtFirstCheck = [...afterMove.rankings];
          const firstFinished = afterMove.rankings[0];
          const leftoverOnTrack = afterMove.pieces.filter(
            (p) => p.colorIdx === firstFinished && p.state !== "goal" && p.state !== "hangar"
          );
          assert.equal(
            leftoverOnTrack.length,
            0,
            "Finished player's remaining non-goal pieces should return to hangar"
          );
        }

        if (afterMove.subPhase === "animating") {
          table.onAnimDone("s0");
          table.onAnimDone("s1");
          table.onAnimDone("s2");
        }
      }

      const finalState = table.getState();
      assert.equal(finalState.phase, "finished", `Game should finish in mode=${winEndMode}`);
      assert.equal(finalState.rankings.length, 3);
      assert.equal(finalState.winnerColor, finalState.rankings[0]);

      const playerFinishEvents = emittedEvents.filter((e) => e.type === "PLAYER_FINISH");
      const gameWinEvents = emittedEvents.filter((e) => e.type === "GAME_WIN");
      assert.equal(gameWinEvents.length, 1);

      if (winEndMode === "first_winner") {
        assert.equal(playerFinishEvents.length, 0);
      } else {
        assert.equal(sawFirstFinishContinuing, true, "Should continue playing after 1st finish");
        assert.equal(finishedColorsAtFirstCheck.length, 1);
        assert.equal(playerFinishEvents.length, 1);
        assert.equal(
          playerFinishEvents[0].type === "PLAYER_FINISH" ? playerFinishEvents[0].rank : -1,
          1
        );
      }
    }
  } finally {
    Math.random = origRandom;
  }
});

test("rollCryptoDice: returns valid 1..6 uniformly using OS CSPRNG", () => {
  const counts = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 6000; i++) {
    const v = rollCryptoDice();
    assert.ok(Number.isInteger(v) && v >= 1 && v <= 6, `Invalid dice value: ${v}`);
    counts[v - 1] += 1;
  }
  for (let face = 0; face < 6; face++) {
    assert.ok(
      counts[face] >= 850 && counts[face] <= 1150,
      `Face ${face + 1} count ${counts[face]} out of [850, 1150]`
    );
  }
});

test("stackRoadblock: launch piece hitting wall at step 1 bounces back to launch without fighting", () => {
  const rules = baseRules({
    stackEnabled: true,
    stackRoadblock: true,
    stackCombat: "majority_or_mutual"
  });
  const wallRing = relStepToRingIndex(0, 1);
  const blueRel = ringIndexToRelStep(2, wallRing)!;
  const pieces = [
    makePiece(0, 0, "launch", 0),
    makePiece(2, 0, "track", blueRel),
    makePiece(2, 1, "track", blueRel)
  ];
  const res = executeMove(pieces, { pieceIds: ["red_0"], kind: "move" }, 3, rules, []);
  assert.equal(res.bounced, true);
  assert.equal(res.captured, false);
  assert.equal(res.pieces[0].state, "launch");
  assert.equal(res.pieces[0].relStep, 0);
  assert.equal(res.pieces[1].state, "track");
  assert.equal(res.pieces[2].state, "track");
  assertNoEnemyCoexistence(res.pieces);
});

test("gameTable: mutual requestRestart resets immediately & hidden ack does not cut off foreground player", () => {
  let latestBatchId: number | undefined;
  const table = new GameTable(
    {
      emitState: () => {},
      emitGameEvents: (payload) => {
        latestBatchId = payload.batchId;
      },
      emitRulesChanged: () => {},
      emitError: () => {}
    },
    { persistRules: false, rollDice: () => 2 }
  );

  table.onConnect("s1", "tok1", "玩家A");
  table.onConnect("s2", "tok2", "玩家B");
  table.onSeatClaim("s1", 0);
  table.onSeatClaim("s2", 2);
  table.onSeatReady("s1", true);
  table.onSeatReady("s2", true);

  assert.equal(table.getState().phase, "playing");

  // During active human turn's animation, a hidden tab ack from opponent must NOT cut off s1
  table.onGameRoll("s1"); // no legal moves with roll 2 -> enters animating
  assert.equal(table.getState().subPhase, "animating");
  table.onAnimDone("s2", latestBatchId, true);
  assert.equal(table.getState().subPhase, "animating");
  table.onAnimDone("s1", latestBatchId, false);
  assert.equal(table.getState().subPhase, "awaiting_roll");

  // Now check AI-controlled seat: hidden ack from s2 alone must NOT flush while s1 is in foreground
  table.onSeatSetAutoPlay("s2", 2, true);
  table.onGameRoll("s2"); // rejected because autoPlay
  // Trigger another batch by having s1 act when it's s2's turn -> swap back to s1 with autoPlay test
  table.onSeatSetAutoPlay("s2", 2, false);
  table.onRequestRestart("s1");
  assert.equal(table.getState().phase, "playing");
  assert.notEqual(table.getState().restartRequest, null);

  // s2 also clicking requestRestart should immediately reset to setup instead of deadlocking
  table.onRequestRestart("s2");
  assert.equal(table.getState().phase, "setup");
  assert.equal(table.getState().restartRequest, null);

  // Also verify self-cancel via onRespondRestart(false)
  table.onSeatReady("s1", true);
  table.onSeatReady("s2", true);
  assert.equal(table.getState().phase, "playing");
  table.onRequestRestart("s1");
  assert.notEqual(table.getState().restartRequest, null);
  table.onRespondRestart("s1", false);
  assert.equal(table.getState().restartRequest, null);
  assert.equal(table.getState().phase, "playing");

  // Clean up timers
  table.onRequestRestart("s1");
  table.onRequestRestart("s2");
});

test("gameTable: records structured notation entries for no_move, takeoff, move, and resets cleanly", () => {
  let nextDice = 2;
  const table = new GameTable(
    {
      emitState: () => {},
      emitGameEvents: () => {},
      emitRulesChanged: () => {},
      emitError: () => {}
    },
    { persistRules: false, rollDice: () => nextDice }
  );

  table.onConnect("s1", "tok1", "棋手甲");
  table.onConnect("s2", "tok2", "棋手乙");
  table.onSeatClaim("s1", 0);
  table.onSeatClaim("s2", 2);
  table.onRulesUpdate("s1", { takeoffRolls: [6], startingOnLaunch: 0, extraRollOnSix: true });
  table.onSeatReady("s1", true);
  table.onSeatReady("s2", true);

  assert.equal(table.getState().notation.length, 0);
  assert.notEqual(table.getState().gameStartedAt, null);

  // 1) s1 rolls 2 -> no legal move
  nextDice = 2;
  table.onGameRoll("s1");
  table.onAnimDone("s1");
  let notation = table.getState().notation;
  assert.equal(notation.length, 1);
  assert.equal(notation[0].seq, 1);
  assert.equal(notation[0].dice, 2);
  assert.equal(notation[0].action, "no_move");
  assert.ok(notation[0].tags.includes("无可行棋"));

  // 2) s2 rolls 6 -> takeoff
  nextDice = 6;
  table.onGameRoll("s2");
  const takeoffMove = table.getState().legalMoves[0];
  table.onGameMove("s2", takeoffMove.moveId);
  table.onAnimDone("s2");
  notation = table.getState().notation;
  assert.equal(notation.length, 2);
  assert.equal(notation[1].seq, 2);
  assert.equal(notation[1].action, "takeoff");
  assert.equal(notation[1].fromLabel, "机库");
  assert.equal(notation[1].toLabel, "起飞坪");
  assert.ok(notation[1].tags.includes("起飞"));
  assert.ok(notation[1].tags.includes("6点再掷"));

  // 3) s2 extra roll 4 -> move onto outer ring
  nextDice = 4;
  table.onGameRoll("s2");
  const walkMove = table.getState().legalMoves[0];
  table.onGameMove("s2", walkMove.moveId);
  table.onAnimDone("s2");
  notation = table.getState().notation;
  assert.equal(notation.length, 3);
  assert.equal(notation[2].action, "move");
  assert.equal(notation[2].fromLabel, "起飞坪");
  assert.ok(notation[2].toLabel.startsWith("外环 "));
  assert.ok(notation[2].summary.includes("棋手乙"));

  // 4) Reset clears notation cleanly
  table.onRequestRestart("s1");
  table.onRequestRestart("s2");
  assert.equal(table.getState().notation.length, 0);
  assert.equal(table.getState().gameStartedAt, null);
});

test("gameTable: archives completed and mid-game restarted matches into matchHistory", () => {
  const table = new GameTable(
    {
      emitState: () => {},
      emitGameEvents: () => {},
      emitRulesChanged: () => {},
      emitError: () => {}
    },
    { persistRules: false, persistHistory: false, rollDice: () => 6 }
  );

  table.onConnect("s1", "tok1", "玩家一");
  table.onConnect("s2", "tok2", "玩家二");
  table.onSeatClaim("s1", 0);
  table.onSeatClaim("s2", 2);
  table.onRulesUpdate("s1", {
    piecesToWin: 2,
    startingOnLaunch: 1,
    overshootRule: "win_anyway",
    extraRollOnSix: false,
    threeSixesPenalty: "none",
    enableAirCapture: false,
    stackEnabled: false,
    tornado: { ...getDefaultPreset().rules.tornado, enabled: false }
  });
  table.onSeatReady("s1", true);
  table.onSeatReady("s2", true);
  table.onAnimDone("s1");
  table.onAnimDone("s2");

  // Match 1: play until completion
  const sockByColor: Record<number, string> = { 0: "s1", 2: "s2" };
  for (let i = 0; i < 120; i++) {
    const st = table.getState();
    if (st.phase === "finished") break;
    const sock = sockByColor[st.activeColorIdx!];
    table.onGameRoll(sock);
    const after = table.getState();
    if (after.subPhase === "awaiting_move" && after.legalMoves.length > 0) {
      const pick =
        after.legalMoves.find((m) => m.willGoal) ??
        after.legalMoves.find((m) => m.kind !== "takeoff") ??
        after.legalMoves[0];
      table.onGameMove(sock, pick.moveId);
    }
    if (table.getState().subPhase === "animating") {
      table.onAnimDone("s1");
      table.onAnimDone("s2");
    }
  }

  assert.equal(table.getState().phase, "finished");
  assert.equal(table.getState().matchHistory.length, 1);
  assert.equal(table.getState().matchHistory[0].endReason, "completed");
  const match1Id = table.getState().matchHistory[0].matchId;
  const match1Steps = table.getState().matchHistory[0].totalSteps;
  assert.ok(match1Steps > 0);
  assert.equal(table.getMatchHistoryRecord(match1Id)?.notation.length, match1Steps);

  // Returning to setup after completion must NOT duplicate match 1
  table.onRequestRestart("s1");
  table.onRequestRestart("s2");
  assert.equal(table.getState().matchHistory.length, 1);

  // Match 2: play 2 turns then restart mid-game
  table.onSeatReady("s1", true);
  table.onSeatReady("s2", true);
  table.onAnimDone("s1");
  table.onAnimDone("s2");

  for (let i = 0; i < 2; i++) {
    const st = table.getState();
    const sock = sockByColor[st.activeColorIdx!];
    table.onGameRoll(sock);
    const m = table.getState().legalMoves[0];
    table.onGameMove(sock, m.moveId);
    table.onAnimDone("s1");
    table.onAnimDone("s2");
  }

  table.onRequestRestart("s1");
  table.onRequestRestart("s2");

  const hist = table.getState().matchHistory;
  assert.equal(hist.length, 2);
  assert.equal(hist[0].endReason, "restarted");
  assert.equal(hist[0].totalSteps, 2);
  assert.equal(hist[1].matchId, match1Id);
  assert.equal(hist[1].endReason, "completed");
  assert.equal(table.getAllMatchHistoryRecords().length, 2);

  // Verify per-seat AI config & full rules parameters in archived record and TXT export
  table.onSeatSetMode("s1", 1, "ai");
  table.onSeatSetAiConfig("s1", 1, 50, "aggressive");
  table.onSeatSetAiConfig("s1", 0, 75, "defensive");
  table.onRulesUpdate("s1", {
    tornado: {
      ...getDefaultPreset().rules.tornado,
      enabled: true,
      spawnMode: "fixed_rounds",
      spawnIntervalMin: 3,
      spawnIntervalMax: 3,
      driftPerRound: 2
    }
  });
  table.onSeatReady("s1", true);
  table.onSeatReady("s2", true);
  table.onAnimDone("s1");
  table.onAnimDone("s2");

  const turnColor = table.getState().activeColorIdx!;
  const turnSock = turnColor === 0 ? "s1" : turnColor === 2 ? "s2" : null;
  if (turnSock) {
    table.onGameRoll(turnSock);
    const mv = table.getState().legalMoves[0];
    if (mv) table.onGameMove(turnSock, mv.moveId);
    table.onAnimDone("s1");
    table.onAnimDone("s2");
  }
  table.onRequestRestart("s1");
  table.onRequestRestart("s2");

  const latestSummary = table.getState().matchHistory[0];
  const latestRecord = table.getMatchHistoryRecord(latestSummary.matchId)!;
  const seat0 = latestRecord.seats.find((s) => s.colorIdx === 0)!;
  const seat1 = latestRecord.seats.find((s) => s.colorIdx === 1)!;
  assert.equal(seat0.aiStrength, 75);
  assert.equal(seat0.aiStyle, "defensive");
  assert.equal(seat1.mode, "ai");
  assert.equal(seat1.aiStrength, 50);
  assert.equal(seat1.aiStyle, "aggressive");

  const txt = formatMatchRecordTxt(latestRecord);
  assert.ok(txt.includes("大师50%/进攻"), "TXT should include AI seat strength and style");
  assert.ok(txt.includes("托管:大师75%/稳健"), "TXT should include human autopilot AI config");
  for (const group of ["基础与起飞", "跳跃与飞行", "叠子与战斗", "终点与胜利", "龙卷风系统"]) {
    assert.ok(txt.includes(`[${group}]`), `TXT should include rule group ${group}`);
  }
  assert.ok(txt.includes("每 3 回合"), "TXT should include tornado interval");
  assert.ok(txt.includes("2 格"), "TXT should include tornado drift");
});

// ===== 7. Unified Master AI Engine & Per-Seat Strength =====
test("gameTable: per-seat AI config allows tuning each AI seat and own autopilot only", () => {
  const errors: string[] = [];
  const table = new GameTable(
    {
      emitState: () => {},
      emitGameEvents: () => {},
      emitRulesChanged: () => {},
      emitError: (_sid, msg) => errors.push(msg)
    },
    { persistRules: false, persistHistory: false }
  );

  table.onConnect("s1", "tok1", "玩家A");
  table.onConnect("s2", "tok2", "玩家B");
  table.onSeatClaim("s1", 0);
  table.onSeatClaim("s2", 2);
  table.onSeatSetMode("s1", 1, "ai");
  table.onSeatSetMode("s1", 3, "ai");

  // Configure each AI seat independently
  table.onSeatSetAiConfig("s1", 1, 50, "aggressive");
  table.onSeatSetAiConfig("s2", 3, 100, "defensive");
  assert.equal(table.getState().seats[1].aiStrength, 50);
  assert.equal(table.getState().seats[1].aiStyle, "aggressive");
  assert.equal(table.getState().seats[3].aiStrength, 100);
  assert.equal(table.getState().seats[3].aiStyle, "defensive");

  // Human owner can tune own autopilot AI, opponent cannot
  table.onSeatSetAiConfig("s1", 0, 75, "defensive");
  assert.equal(table.getState().seats[0].aiStrength, 75);
  assert.equal(table.getState().seats[0].aiStyle, "defensive");

  const errBefore = errors.length;
  table.onSeatSetAiConfig("s2", 0, 25, "aggressive");
  assert.ok(errors.length > errBefore);
  assert.equal(table.getState().seats[0].aiStrength, 75);

  // Settings survive game start and cannot be changed mid-game
  table.onSeatReady("s1", true);
  table.onSeatReady("s2", true);
  assert.equal(table.getState().phase, "playing");
  assert.equal(table.getState().seats[1].aiStrength, 50);
  assert.equal(table.getState().seats[0].aiStyle, "defensive");

  const errMidAi = errors.length;
  table.onSeatSetAiConfig("s1", 1, 25, "defensive");
  assert.ok(errors.length > errMidAi && errors[errors.length - 1].includes("对局进行中"));
  assert.equal(table.getState().seats[1].aiStrength, 50);
  assert.equal(table.getState().seats[1].aiStyle, "aggressive");

  const errMidOwn = errors.length;
  table.onSeatSetAiConfig("s1", 0, 25, "aggressive");
  assert.ok(errors.length > errMidOwn && errors[errors.length - 1].includes("对局进行中"));
  assert.equal(table.getState().seats[0].aiStrength, 75);
  assert.equal(table.getState().seats[0].aiStyle, "defensive");

  table.onRequestRestart("s1");
  table.onRequestRestart("s2");
  assert.equal(table.getState().phase, "setup");
  assert.equal(table.getState().seats[1].aiStrength, 50);
  assert.equal(table.getState().seats[0].aiStyle, "defensive");
});

test("aiEngine: precious [6] takeoff priority and avoiding unnecessary extra takeoff", () => {
  // Case A: Only 1 plane out, piecesToWin=4, [6]-only takeoff -> take off!
  {
    const rules = baseRules({
      takeoffRolls: [6],
      piecesToWin: 4,
      enableJump: false,
      enableFlight: false
    });
    const pieces = [
      makePiece(0, 0, "track", 10),
      makePiece(0, 1, "hangar", -2),
      makePiece(0, 2, "hangar", -2),
      makePiece(0, 3, "hangar", -2),
      makePiece(2, 0, "hangar", -2)
    ];
    const moves = computeLegalMoves(pieces, 0, 6, rules, []);
    const chosen = chooseMasterAiMove(moves, pieces, rules, 0, [], { dice: 6 });
    assert.equal(chosen.kind, "takeoff", "With only 1 piece out and scarce [6], AI must take off");
  }

  // Case B: Already have 2 planes out with piecesToWin=2 -> save the 6 for advancing runners!
  {
    const rules = baseRules({
      takeoffRolls: [6],
      piecesToWin: 2,
      enableJump: false,
      enableFlight: false
    });
    const pieces = [
      makePiece(0, 0, "track", 20),
      makePiece(0, 1, "track", 30),
      makePiece(0, 2, "hangar", -2),
      makePiece(0, 3, "hangar", -2),
      makePiece(2, 0, "hangar", -2)
    ];
    const moves = computeLegalMoves(pieces, 0, 6, rules, []);
    const chosen = chooseMasterAiMove(moves, pieces, rules, 0, [], { dice: 6 });
    assert.notEqual(chosen.kind, "takeoff", "With piecesToWin=2 and 2 already active, should not waste 6 on a 3rd plane");
  }
});

test("aiEngine: refuses suicide into enemy 2-stack even at low aiStrength", () => {
  const rules = baseRules({
    stackEnabled: true,
    stackCombat: "majority_or_mutual",
    enableJump: false,
    enableFlight: false
  });
  const enemyRing = relStepToRingIndex(0, 10);
  const blueRel = ringIndexToRelStep(2, enemyRing)!;
  const pieces = [
    makePiece(0, 0, "track", 7),  // rolling 3 hits enemy 2-stack at 10 -> REPELLED suicide!
    makePiece(0, 1, "track", 25), // safe alternative move: 25 -> 28
    makePiece(2, 0, "track", blueRel),
    makePiece(2, 1, "track", blueRel)
  ];
  const moves = computeLegalMoves(pieces, 0, 3, rules, []);

  const masterPick = chooseMasterAiMove(moves, pieces, rules, 0, [], { dice: 3, aiStrength: 100 });
  assert.equal(masterPick.pieceIds[0], "red_1", "Master AI must refuse suicide into 2-stack");

  for (const r of [0, 0.25, 0.5, 0.75, 0.99]) {
    const softPick = chooseMasterAiMove(moves, pieces, rules, 0, [], {
      dice: 3,
      aiStrength: 25,
      rng: () => r
    });
    assert.equal(softPick.pieceIds[0], "red_1", "Even 25% strength Master AI must refuse voluntary suicide");
  }
});

test("aiEngine: avoids home[2] air-capture under opposite-color flight threat", () => {
  const rules = baseRules({
    enableAirCapture: true,
    enableFlight: true,
    enableJump: false
  });
  const pieces = [
    makePiece(0, 0, "home", 51),  // roll 2 lands on home[2] (53) -> exposed to blue's 18->30 fly!
    makePiece(0, 1, "home", 52),  // roll 2 lands safely on home[3] (54)!
    makePiece(2, 0, "track", 15)  // blue at 15 can roll 3 -> 18 -> fly 30 (air captures red home[2]!)
  ];
  const moves = computeLegalMoves(pieces, 0, 2, rules, []);
  const chosen = chooseAiMove(moves, pieces, rules, 0, [], {
    dice: 2,
    activeColors: [0, 2]
  });
  assert.equal(chosen.pieceIds[0], "red_1", "Master AI should avoid parking on home[2] under air-capture threat");
});

test("aiEngine: piecesToWin=2 focuses on top-2 runners over lagging 3rd piece", () => {
  const rules = baseRules({
    piecesToWin: 2,
    enableJump: false,
    enableFlight: false
  });
  const pieces = [
    makePiece(0, 0, "track", 35), // top-2 runner
    makePiece(0, 1, "track", 32), // top-2 runner
    makePiece(0, 2, "track", 5),  // lagging 3rd piece (not needed!)
    makePiece(2, 0, "hangar", -2)
  ];
  const moves = computeLegalMoves(pieces, 0, 3, rules, []);
  const chosen = chooseMasterAiMove(moves, pieces, rules, 0, [], { dice: 3 });
  assert.ok(
    chosen.pieceIds[0] === "red_0" || chosen.pieceIds[0] === "red_1",
    `Expected top-2 runner, got ${chosen.pieceIds[0]}`
  );
});

test("aiEngine: early tornado positive EV vs late tornado negative EV (random_ring)", () => {
  const rules = baseRules({
    enableJump: false,
    enableFlight: false,
    tornado: {
      enabled: true,
      effect: "random_ring",
      triggerOn: "land",
      triggerLandingEffects: false
    }
  });

  // Early game: red_0 at step 1 can hit tornado at step 4 (mean teleport ~25.5 => huge +EV!)
  {
    const tRing = relStepToRingIndex(0, 4);
    const tornados: ActiveTornado[] = [{ id: "t1", ringIndex: tRing, remainingRounds: null, source: "initial" }];
    const pieces = [
      makePiece(0, 0, "track", 1),
      makePiece(0, 1, "track", 20),
      makePiece(2, 0, "hangar", -2)
    ];
    const moves = computeLegalMoves(pieces, 0, 3, rules, tornados);
    const chosen = chooseMasterAiMove(moves, pieces, rules, 0, tornados, { dice: 3 });
    assert.equal(chosen.pieceIds[0], "red_0", "Early-game piece should take positive-EV random_ring tornado");
  }

  // Late game: red_0 at step 42 would hit tornado at step 45 (mean teleport ~25.5 => huge -EV!)
  {
    const tRing = relStepToRingIndex(0, 45);
    const tornados: ActiveTornado[] = [{ id: "t2", ringIndex: tRing, remainingRounds: null, source: "initial" }];
    const pieces = [
      makePiece(0, 0, "track", 42),
      makePiece(0, 1, "track", 20),
      makePiece(2, 0, "hangar", -2)
    ];
    const moves = computeLegalMoves(pieces, 0, 3, rules, tornados);
    const chosen = chooseMasterAiMove(moves, pieces, rules, 0, tornados, { dice: 3 });
    assert.equal(chosen.pieceIds[0], "red_1", "Late-game piece must avoid negative-EV random_ring tornado");
  }
});

test("aiEngine: consecutiveSixes===2 with return_last_piece protects advanced leader", () => {
  const rules = baseRules({
    takeoffRolls: [6],
    extraRollOnSix: true,
    threeSixesPenalty: "return_last_piece",
    piecesToWin: 4,
    enableJump: false,
    enableFlight: false
  });
  const pieces = [
    makePiece(0, 0, "track", 44), // valuable leader (44 + 6 = 50, NOT goal yet!)
    makePiece(0, 1, "track", 4),  // cheap piece (good sacrifice shield!)
    makePiece(0, 2, "track", 10),
    makePiece(0, 3, "track", 15),
    makePiece(2, 0, "hangar", -2)
  ];
  const moves = computeLegalMoves(pieces, 0, 6, rules, []);
  const chosen = chooseMasterAiMove(moves, pieces, rules, 0, [], {
    dice: 6,
    consecutiveSixes: 2,
    lastMovedPieceId: "red_0"
  });
  assert.notEqual(
    chosen.pieceIds[0],
    "red_0",
    "At consecutiveSixes===2 with return_last_piece, should shield the relStep=44 leader by moving a cheaper piece"
  );
  assert.equal(chosen.pieceIds[0], "red_1", "Should pick the cheapest piece red_1 as shield");
});

test("chooseMasterAiMove: lower aiStrength still takes immediate winning goal", () => {
  const rules = baseRules({
    piecesToWin: 2,
    overshootRule: "win_anyway",
    enableJump: false,
    enableFlight: false
  });
  const pieces = [
    makePiece(0, 0, "goal", 56),
    makePiece(0, 1, "home", 54), // rolling 2 wins immediately!
    makePiece(0, 2, "track", 10),
    makePiece(2, 0, "hangar", -2)
  ];
  const moves = computeLegalMoves(pieces, 0, 2, rules, []);
  for (const r of [0, 0.3, 0.7, 0.99]) {
    const chosen = chooseMasterAiMove(moves, pieces, rules, 0, [], {
      dice: 2,
      aiStrength: 25,
      rng: () => r
    });
    assert.equal(chosen.willGoal, true, "Even at 25% strength, AI must take immediate victory");
  }
});

test("tornado CSPRNG: default randomInt spawn, drift, and random_ring stay valid", () => {
  const rules = baseRules({
    tornado: {
      enabled: true,
      spawnMode: "probability",
      spawnProbability: 60,
      initialCount: 2,
      maxActive: 4,
      durationMode: "random_range",
      durationMin: 1,
      durationMax: 3,
      driftPerRound: 2,
      allowSpawnOnOccupied: true,
      avoidSpecialTiles: false,
      effect: "random_ring",
      consumeOnTrigger: false,
      triggerLandingEffects: false
    }
  });

  for (let i = 0; i < 200; i++) {
    const pieces = [makePiece(0, 0, "track", 10)];
    const init = initGameTornados(rules.tornado, pieces);
    assert.equal(init.tornados.length, 2);
    for (const t of init.tornados) {
      assert.ok(Number.isInteger(t.ringIndex) && t.ringIndex >= 0 && t.ringIndex < 52);
    }

    const adv = onRoundAdvance(rules, init.tornados, pieces, init.tracker);
    for (const t of adv.tornados) {
      assert.ok(Number.isInteger(t.ringIndex) && t.ringIndex >= 0 && t.ringIndex < 52);
    }

    const curRing = relStepToRingIndex(0, 10);
    const trigT: ActiveTornado = {
      id: `csprng_${i}`,
      ringIndex: curRing,
      remainingRounds: null,
      source: "initial"
    };
    const trigPieces = [makePiece(0, 0, "track", 10)];
    resolveTornadoTrigger(trigT, trigPieces, trigPieces, [trigT], rules);
    const nextRing = relStepToRingIndex(0, trigPieces[0].relStep);
    assert.notEqual(nextRing, curRing);
    assert.notEqual(ringIndexToRelStep(0, nextRing), null);
  }
});

test("presetsStore & gameTable: preserves AI seats and AI strength/style across rematches and restarts", () => {
  const tmpFile = path.join(os.tmpdir(), `aeroplane-last-rules-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  try {
    const seatsToSave: PersistedSeatConfig[] = [
      { colorIdx: 0, mode: "human", aiStrength: 75, aiStyle: "defensive" },
      { colorIdx: 1, mode: "ai", aiStrength: 50, aiStyle: "aggressive" },
      { colorIdx: 2, mode: "human", aiStrength: 100, aiStyle: "balanced" },
      { colorIdx: 3, mode: "ai", aiStrength: 25, aiStyle: "balanced" }
    ];
    const rules = baseRules({ piecesToWin: 3 });
    saveLastRules(rules, "QQ 经典版", seatsToSave, tmpFile);
    const loaded = loadLastRules(tmpFile);
    assert.ok(loaded);
    assert.equal(loaded.rules.piecesToWin, 3);
    assert.deepEqual(loaded.seats, seatsToSave);

    // Calling saveLastRules without seats preserves existing seats
    saveLastRules(baseRules({ piecesToWin: 2 }), null, undefined, tmpFile);
    const loadedAgain = loadLastRules(tmpFile);
    assert.ok(loadedAgain);
    assert.equal(loadedAgain.rules.piecesToWin, 2);
    assert.deepEqual(loadedAgain.seats, seatsToSave);
  } finally {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  }

  // Across multiple rematches in GameTable, AI seats & configs stay intact
  const table = new GameTable(
    {
      emitState: () => {},
      emitGameEvents: () => {},
      emitRulesChanged: () => {},
      emitError: () => {}
    },
    { persistRules: false, persistHistory: false, rollDice: () => 6 }
  );

  table.onConnect("s1", "tok1", "玩家A");
  table.onSeatClaim("s1", 0);
  table.onSeatSetMode("s1", 1, "ai");
  table.onSeatSetMode("s1", 2, "empty");
  table.onSeatSetMode("s1", 3, "ai");
  table.onSeatSetAiConfig("s1", 0, 75, "defensive");
  table.onSeatSetAiConfig("s1", 1, 50, "aggressive");
  table.onSeatSetAiConfig("s1", 3, 25, "balanced");

  // Toggle AI seat to empty and back to AI -> retains previous AI strength/style
  table.onSeatSetMode("s1", 1, "empty");
  table.onSeatSetMode("s1", 1, "ai");
  assert.equal(table.getState().seats[1].aiStrength, 50);
  assert.equal(table.getState().seats[1].aiStyle, "aggressive");

  // Start & restart twice
  for (let round = 0; round < 2; round++) {
    table.onSeatReady("s1", true);
    assert.equal(table.getState().phase, "playing");
    table.onRequestRestart("s1");
    assert.equal(table.getState().phase, "setup");

    const st = table.getState();
    assert.equal(st.seats[0].aiStrength, 75);
    assert.equal(st.seats[0].aiStyle, "defensive");
    assert.equal(st.seats[1].mode, "ai");
    assert.equal(st.seats[1].ready, true);
    assert.equal(st.seats[1].connected, true);
    assert.equal(st.seats[1].aiStrength, 50);
    assert.equal(st.seats[1].aiStyle, "aggressive");
    assert.equal(st.seats[3].mode, "ai");
    assert.equal(st.seats[3].ready, true);
    assert.equal(st.seats[3].aiStrength, 25);
    assert.equal(st.seats[3].aiStyle, "balanced");
  }
});

test("computeLegalMoves: sets willStack and stackResultSize when forming a new stack", () => {
  const stackRules = baseRules({ stackEnabled: true, stackMovePolicy: "both", stackRoadblock: true, enableJump: true, enableFlight: false });

  // 1) Direct walk & jump landing on friendly piece on outer ring
  {
    const pieces = [
      makePiece(0, 0, "track", 5),
      makePiece(0, 1, "track", 7),
      makePiece(0, 2, "track", 4) // rolling 2 -> 6 -> jumps to 10
    ];
    const moves = computeLegalMoves(pieces, 0, 2, stackRules, []);
    const direct = moves.find((m) => m.pieceIds[0] === "red_0");
    assert.ok(direct);
    assert.equal(direct.willStack, true);
    assert.equal(direct.stackResultSize, 2);
    assert.ok(direct.label.includes("成叠×2"));

    // Jump onto a friendly piece at step 10
    const piecesJump = [
      makePiece(0, 0, "track", 4), // roll 2 -> 6 (own color?) Wait: relStep 6 % 4 === 2 (own color jump -> 10!)
      makePiece(0, 1, "track", 10)
    ];
    const jumpMoves = computeLegalMoves(piecesJump, 0, 2, stackRules, []);
    const jumpMerge = jumpMoves.find((m) => m.pieceIds[0] === "red_0");
    assert.ok(jumpMerge);
    assert.equal(jumpMerge.willJump, true);
    assert.equal(jumpMerge.willStack, true);
    assert.equal(jumpMerge.stackResultSize, 2);
  }

  // 2) Existing 2-stack moving onto empty tile => willStack: false
  {
    const pieces = [makePiece(0, 0, "track", 5), makePiece(0, 1, "track", 5)];
    const moves = computeLegalMoves(pieces, 0, 3, stackRules, []);
    const whole = moves.find((m) => m.kind === "move_stack");
    const split = moves.find((m) => m.kind === "split_stack");
    assert.ok(whole && split);
    assert.equal(whole.willStack, false);
    assert.equal(split.willStack, false);
  }

  // 3) Existing 2-stack merging onto a 3rd friendly piece => willStack: true, size 3
  {
    const pieces = [
      makePiece(0, 0, "track", 5),
      makePiece(0, 1, "track", 5),
      makePiece(0, 2, "track", 8)
    ];
    const moves = computeLegalMoves(pieces, 0, 3, stackRules, []);
    const whole = moves.find((m) => m.kind === "move_stack");
    const split = moves.find((m) => m.kind === "split_stack");
    assert.ok(whole && split);
    assert.equal(whole.willStack, true);
    assert.equal(whole.stackResultSize, 3);
    assert.equal(split.willStack, true);
    assert.equal(split.stackResultSize, 2);
  }

  // 4) stackEnabled: false => willStack: false
  {
    const noStack = baseRules({ stackEnabled: false, enableJump: false, enableFlight: false });
    const pieces = [makePiece(0, 0, "track", 5), makePiece(0, 1, "track", 7)];
    const moves = computeLegalMoves(pieces, 0, 2, noStack, []);
    assert.equal(moves.find((m) => m.pieceIds[0] === "red_0")?.willStack, false);
  }

  // 5) Friendly piece inside home runway => willStack: false
  {
    const pieces = [makePiece(0, 0, "home", 51), makePiece(0, 1, "home", 53)];
    const moves = computeLegalMoves(pieces, 0, 2, stackRules, []);
    assert.equal(moves.find((m) => m.pieceIds[0] === "red_0")?.willStack, false);
  }

  // 6) Splitting a 2-stack and bouncing off roadblock back to starting tile => willStack: false
  {
    const wallRing = relStepToRingIndex(0, 5);
    const blueRel = ringIndexToRelStep(2, wallRing)!;
    const pieces = [
      makePiece(0, 0, "track", 3),
      makePiece(0, 1, "track", 3),
      makePiece(2, 0, "track", blueRel),
      makePiece(2, 1, "track", blueRel)
    ];
    const moves = computeLegalMoves(pieces, 0, 4, stackRules, []);
    const split = moves.find((m) => m.kind === "split_stack");
    assert.ok(split);
    assert.equal(split.willBounce, true);
    assert.equal(split.toNodeId, split.fromNodeId);
    assert.equal(split.willStack, false);
  }
});

test("computeLegalMoves: truncates previewPath and toNodeId at tornado tile when triggered", () => {
  const passRules = baseRules({
    enableJump: true,
    enableFlight: true,
    allowJumpThenFly: true,
    tornado: {
      enabled: true,
      triggerOn: "pass",
      effect: "random_ring",
      triggerLandingEffects: true
    }
  });
  const landRules = baseRules({
    enableJump: true,
    enableFlight: true,
    allowJumpThenFly: true,
    tornado: {
      enabled: true,
      triggerOn: "land",
      effect: "random_ring",
      triggerLandingEffects: true
    }
  });

  // 1) triggerOn: "pass", relStep 1, roll 5, tornado at relStep 3 -> stops at 3, no jump to 10
  {
    const tRing = relStepToRingIndex(0, 3);
    const tornados: ActiveTornado[] = [{ id: "tp1", ringIndex: tRing, remainingRounds: null, source: "initial" }];
    const pieces = [makePiece(0, 0, "track", 1)];
    const mv = computeLegalMoves(pieces, 0, 5, passRules, tornados)[0];
    assert.equal(mv.willHitTornado, true);
    assert.equal(mv.toNodeId, `ring_${tRing}`);
    assert.deepEqual(mv.previewPath, [
      `ring_${relStepToRingIndex(0, 1)}`,
      `ring_${relStepToRingIndex(0, 2)}`,
      `ring_${tRing}`
    ]);
    assert.equal(mv.willJump, false);
  }

  // 2) triggerOn: "land", relStep 1, roll 5, tornado at relStep 3 -> passes over cleanly, jumps 6 -> 10
  {
    const tRing = relStepToRingIndex(0, 3);
    const tornados: ActiveTornado[] = [{ id: "tl1", ringIndex: tRing, remainingRounds: null, source: "initial" }];
    const pieces = [makePiece(0, 0, "track", 1)];
    const mv = computeLegalMoves(pieces, 0, 5, landRules, tornados)[0];
    assert.equal(mv.willHitTornado, false);
    assert.equal(mv.willJump, true);
    assert.equal(mv.toNodeId, `ring_${relStepToRingIndex(0, 10)}`);
  }

  // 3) triggerOn: "land", relStep 4, roll 2, tornado at relStep 6 (jump tile) -> stops at 6, no jump
  {
    const tRing = relStepToRingIndex(0, 6);
    const tornados: ActiveTornado[] = [{ id: "tl2", ringIndex: tRing, remainingRounds: null, source: "initial" }];
    const pieces = [makePiece(0, 0, "track", 4)];
    const mv = computeLegalMoves(pieces, 0, 2, landRules, tornados)[0];
    assert.equal(mv.willHitTornado, true);
    assert.equal(mv.toNodeId, `ring_${tRing}`);
    assert.equal(mv.willJump, false);
  }

  // 4) triggerOn: "land", relStep 12, roll 2 -> jumps 14 -> 18 where tornado sits -> stops at 18, no fly
  {
    const tRing = relStepToRingIndex(0, 18);
    const tornados: ActiveTornado[] = [{ id: "tl3", ringIndex: tRing, remainingRounds: null, source: "initial" }];
    const pieces = [makePiece(0, 0, "track", 12)];
    const mv = computeLegalMoves(pieces, 0, 2, landRules, tornados)[0];
    assert.equal(mv.willJump, true);
    assert.equal(mv.willHitTornado, true);
    assert.equal(mv.willFly, false);
    assert.equal(mv.toNodeId, `ring_${tRing}`);
  }

  // 5) triggerOn: "pass" with triggerLandingEffects and enemy at ring 0 (where dummy rng=0 sends piece) -> no false willCapture
  {
    const tRing = relStepToRingIndex(0, 3);
    const enemyRel = ringIndexToRelStep(2, 0)!;
    const tornados: ActiveTornado[] = [{ id: "tp2", ringIndex: tRing, remainingRounds: null, source: "initial" }];
    const pieces = [
      makePiece(0, 0, "track", 1),
      makePiece(2, 0, "track", enemyRel)
    ];
    const mv = computeLegalMoves(pieces, 0, 5, passRules, tornados)[0];
    assert.equal(mv.willHitTornado, true);
    assert.equal(mv.willCapture, false);
    assert.equal(mv.toNodeId, `ring_${tRing}`);
  }
});

test("gameTable: sends full snapshot on connect and slim delta payloads during gameplay", () => {
  const fullSnapshots: Array<{ socketId: string; state: TableState }> = [];
  const stateDeltas: Array<{ state: WireTableState; excludeSocketId?: string }> = [];
  const eventStates: WireTableState[] = [];

  const table = new GameTable(
    {
      emitState: (state, excludeSocketId) => {
        stateDeltas.push({ state, excludeSocketId });
      },
      emitStateTo: (socketId, state) => {
        fullSnapshots.push({ socketId, state });
      },
      emitGameEvents: (payload) => {
        eventStates.push(payload.state);
      },
      emitRulesChanged: () => {},
      emitError: () => {}
    },
    { persistRules: false, persistHistory: false, rollDice: () => 6 }
  );

  // 1) Connect sends full snapshot directly to new socket
  table.onConnect("s1", "tok1", "甲");
  assert.equal(fullSnapshots.length, 1);
  assert.equal(fullSnapshots[0].socketId, "s1");
  assert.ok(Array.isArray(fullSnapshots[0].state.presets));
  assert.ok(Array.isArray(fullSnapshots[0].state.matchHistory));
  assert.ok(Array.isArray(fullSnapshots[0].state.notation));
  assert.ok(Array.isArray(fullSnapshots[0].state.logs));
  assert.equal(stateDeltas[0].excludeSocketId, "s1");

  table.onConnect("s2", "tok2", "乙");
  table.onSeatClaim("s1", 0);
  table.onSeatClaim("s2", 2);
  table.onSeatReady("s1", true);
  table.onSeatReady("s2", true);
  table.onAnimDone("s1");
  table.onAnimDone("s2");

  // Clear captured arrays before active turn
  stateDeltas.length = 0;
  eventStates.length = 0;

  // 2) Roll + move sends slim deltas (no full presets/matchHistory/notation/logs)
  table.onGameRoll("s1");
  assert.equal(eventStates.length, 1);
  assert.equal(eventStates[0].presets, undefined);
  assert.equal(eventStates[0].matchHistory, undefined);
  assert.equal(eventStates[0].notation, undefined);
  assert.equal(eventStates[0].logs, undefined);
  assert.ok((eventStates[0].logsAppend?.length ?? 0) >= 1);

  const mv = table.getState().legalMoves[0];
  table.onGameMove("s1", mv.moveId);
  assert.equal(eventStates.length, 2);
  assert.equal(eventStates[1].presets, undefined);
  assert.equal(eventStates[1].matchHistory, undefined);
  assert.equal(eventStates[1].notation, undefined);
  assert.equal(eventStates[1].logs, undefined);
  assert.equal(eventStates[1].notationAppend?.length, 1);

  // Turn flush emits slim state with no heavy arrays
  stateDeltas.length = 0;
  table.onAnimDone("s1");
  table.onAnimDone("s2");
  assert.equal(stateDeltas.length, 1);
  assert.equal(stateDeltas[0].state.presets, undefined);
  assert.equal(stateDeltas[0].state.matchHistory, undefined);
  assert.equal(stateDeltas[0].state.notation, undefined);
  assert.equal(stateDeltas[0].state.notationAppend, undefined);
  assert.equal(stateDeltas[0].state.logs, undefined);

  // 3) Restart archives match -> emits updated matchHistory + reset notation: []
  stateDeltas.length = 0;
  table.onRequestRestart("s1");
  table.onRequestRestart("s2");
  const resetState = stateDeltas[stateDeltas.length - 1].state;
  assert.ok(Array.isArray(resetState.matchHistory) && resetState.matchHistory.length === 1);
  assert.deepEqual(resetState.notation, []);
  assert.ok(Array.isArray(resetState.logs) && resetState.logs.length === 1);
  assert.equal(resetState.logsAppend, undefined);
});

test("winEndMode first_winner: breaks equal-goal ties by remaining on-board relStep sum", () => {
  let nextRoll = 6;
  const table = new GameTable(
    {
      emitState: () => {},
      emitGameEvents: () => {},
      emitRulesChanged: () => {},
      emitError: () => {}
    },
    { persistRules: false, persistHistory: false, rollDice: () => nextRoll }
  );

  const sockByColor: Record<number, string> = { 0: "s0", 1: "s1", 2: "s2" };
  table.onConnect("s0", "tok0", "砖红");
  table.onConnect("s1", "tok1", "古铜");
  table.onConnect("s2", "tok2", "雾蓝");
  table.onSeatClaim("s0", 0);
  table.onSeatClaim("s1", 1);
  table.onSeatClaim("s2", 2);
  table.onRulesUpdate("s0", {
    takeoffRolls: [6],
    piecesToWin: 2,
    startingOnLaunch: 1,
    overshootRule: "win_anyway",
    extraRollOnSix: true,
    threeSixesPenalty: "none",
    enableJump: false,
    enableFlight: false,
    enableAirCapture: false,
    stackEnabled: false,
    winEndMode: "first_winner",
    tornado: { ...getDefaultPreset().rules.tornado, enabled: false }
  });
  table.onSeatReady("s0", true);
  table.onSeatReady("s1", true);
  table.onSeatReady("s2", true);
  table.onAnimDone("s0");
  table.onAnimDone("s1");
  table.onAnimDone("s2");

  let c0Turns = 0;
  for (let turn = 0; turn < 120; turn++) {
    const st = table.getState();
    if (st.phase === "finished") break;
    const c = st.activeColorIdx!;
    // Round 1: c=0 moves 1, c=1 moves 1, c=2 moves 3 (ring_28, unhit). Round 2: c=0 chains 6s to 2 goals!
    if (c === 0) {
      nextRoll = c0Turns === 0 ? 1 : 6;
      c0Turns += 1;
    } else if (c === 1) {
      nextRoll = 1;
    } else {
      nextRoll = 3;
    }
    const sock = sockByColor[c];
    table.onGameRoll(sock);
    const after = table.getState();
    if (after.subPhase === "awaiting_move" && after.legalMoves.length > 0) {
      const moves = after.legalMoves;
      const own = after.pieces.filter((p) => p.colorIdx === c);
      const stepOf = (pid: string) => own.find((p) => p.id === pid)?.relStep ?? -2;
      const pick =
        c === 0 && own.filter((p) => p.state !== "hangar").length < 2
          ? (moves.find((m) => m.kind === "takeoff") ?? moves[0])
          : [...moves].sort((a, b) => stepOf(b.pieceIds[0]) - stepOf(a.pieceIds[0]))[0];
      table.onGameMove(sock, pick.moveId);
    }
    if (table.getState().subPhase === "animating") {
      table.onAnimDone("s0");
      table.onAnimDone("s1");
      table.onAnimDone("s2");
    }
  }

  const finalState = table.getState();
  assert.equal(finalState.phase, "finished");
  const goalOf = (c: ColorIdx) =>
    finalState.pieces.filter((p) => p.colorIdx === c && p.state === "goal").length;
  const sumOf = (c: ColorIdx) =>
    finalState.pieces
      .filter((p) => p.colorIdx === c && p.state !== "hangar" && p.state !== "goal")
      .reduce((acc, p) => acc + Math.max(0, p.relStep), 0);

  assert.equal(goalOf(1), 0);
  assert.equal(goalOf(2), 0);
  assert.equal(sumOf(2), 3);
  assert.equal(sumOf(1), 1);
  assert.deepEqual(finalState.rankings, [0, 2, 1]);
});

test("aiEngine: does not bounce off step-1 roadblock back to launch to farm exit bonus", () => {
  const rules = baseRules({
    stackEnabled: true,
    stackRoadblock: true,
    stackCombat: "majority_or_mutual",
    enableJump: false,
    enableFlight: false
  });
  const step1Ring = relStepToRingIndex(0, 1);
  const blueRel = ringIndexToRelStep(2, step1Ring)!;
  const pieces = [
    makePiece(0, 0, "launch", 0),   // roll 3 hits enemy 2-stack at step 1 -> bounces back to launch!
    makePiece(0, 1, "track", 20),   // safe alternative: advances 20 -> 23
    makePiece(2, 0, "track", blueRel),
    makePiece(2, 1, "track", blueRel)
  ];
  const moves = computeLegalMoves(pieces, 0, 3, rules, []);
  const chosen = chooseMasterAiMove(moves, pieces, rules, 0, [], { dice: 3 });
  assert.equal(chosen.pieceIds[0], "red_1", "Should advance track piece instead of bouncing back onto launch");
});

test("gameTable: seating, 1B multi-seat sync, 2A setup disconnect auto-release, start & restart guards", () => {
  const errors: string[] = [];
  const table = new GameTable(
    {
      emitState: () => {},
      emitGameEvents: () => {},
      emitRulesChanged: () => {},
      emitError: (_sid, msg) => errors.push(msg)
    },
    { persistRules: false, persistHistory: false, rollDice: () => 6 }
  );

  table.onConnect("s1", "tok1", "玩家甲");
  table.onConnect("s2", "tok2", "玩家乙");
  table.onConnect("s3", "tok3", "旁观丙");

  // Configure 1 unclaimed human seat (0) + 3 AI seats (1, 2, 3)
  table.onSeatSetMode("s1", 0, "human");
  table.onSeatSetMode("s1", 1, "ai");
  table.onSeatSetMode("s1", 2, "ai");
  table.onSeatSetMode("s1", 3, "ai");

  // 1) Unclaimed human seat blocks onGameStart (even with 3 AI seats!)
  table.onGameStart("s1");
  assert.equal(table.getState().phase, "setup");
  assert.ok(errors[errors.length - 1].includes("空置的人类座位"));

  // Claim seat 0 by s1, seat 2 by s2
  table.onSeatSetMode("s1", 2, "human");
  table.onSeatClaim("s1", 0);
  table.onSeatClaim("s2", 2);

  // 2) Online occupied seat cannot be kicked via onSeatSetMode
  const errKick = errors.length;
  table.onSeatSetMode("s3", 0, "ai");
  assert.ok(errors.length > errKick && errors[errors.length - 1].includes("占座"));
  assert.equal(table.getState().seats[0].mode, "human");
  assert.equal(table.getState().seats[0].ownerToken, "tok1");

  // 3) 2A: disconnect during setup auto-releases seat back to open human seat
  table.onSeatReady("s2", true);
  table.onDisconnect("s2");
  assert.equal(table.getState().seats[2].mode, "human");
  assert.equal(table.getState().seats[2].ownerToken, null);
  assert.equal(table.getState().seats[2].ready, false);

  // 4) Rules & AI config updates clear ready flags
  table.onSeatReady("s1", true);
  assert.equal(table.getState().seats[0].ready, true);
  table.onRulesUpdate("s1", { piecesToWin: 3 });
  assert.equal(table.getState().seats[0].ready, false);
  table.onSeatReady("s1", true);
  table.onSeatSetAiConfig("s1", 1, 75, "defensive");
  assert.equal(table.getState().seats[0].ready, false);

  // 5) onSeatRelease keeps seat as open human seat & preserves aiStrength/aiStyle
  table.onSeatSetAiConfig("s1", 0, 50, "aggressive");
  table.onSeatRelease("s1", 0);
  assert.equal(table.getState().seats[0].mode, "human");
  assert.equal(table.getState().seats[0].ownerToken, null);
  assert.equal(table.getState().seats[0].aiStrength, 50);
  assert.equal(table.getState().seats[0].aiStyle, "aggressive");

  // 6) 1B: same player claims two seats -> claiming 2nd seat resets ready across both
  table.onSeatClaim("s1", 0);
  table.onSeatReady("s1", true);
  assert.equal(table.getState().seats[0].ready, true);
  table.onSeatClaim("s1", 2);
  assert.equal(table.getState().seats[0].ready, false);
  assert.equal(table.getState().seats[2].ready, false);

  // Releasing seat 2 and switching it to AI while s1 is ready auto-starts cleanly (no deadlock!)
  table.onSeatRelease("s1", 2);
  table.onSeatReady("s1", true);
  assert.equal(table.getState().phase, "setup");
  table.onSeatSetMode("s1", 2, "ai");
  assert.equal(table.getState().phase, "playing");

  // 7) Spectator s3 cannot request or respond to restart during active human match
  const errSpecReq = errors.length;
  table.onRequestRestart("s3");
  assert.ok(errors.length > errSpecReq && errors[errors.length - 1].includes("仅参战玩家"));
  assert.equal(table.getState().phase, "playing");

  // Re-test spectator respond block with two humans
  table.onRequestRestart("s1");
  assert.equal(table.getState().phase, "setup");
  table.onConnect("s2", "tok2", "玩家乙");
  table.onSeatSetMode("s1", 2, "human");
  table.onSeatClaim("s2", 2);
  table.onSeatReady("s1", true);
  table.onSeatReady("s2", true);
  assert.equal(table.getState().phase, "playing");
  table.onRequestRestart("s1");
  assert.notEqual(table.getState().restartRequest, null);
  const errSpecResp = errors.length;
  table.onRespondRestart("s3", true);
  assert.ok(errors.length > errSpecResp && errors[errors.length - 1].includes("仅参战玩家"));
  assert.equal(table.getState().phase, "playing");
  assert.notEqual(table.getState().restartRequest, null);

  // Cleanup timers
  table.onRespondRestart("s2", true);
  assert.equal(table.getState().phase, "setup");
});

test("gameTable: resets logs on new game/restart and preserves more than 80 logs per match", () => {
  const stateDeltas: WireTableState[] = [];
  const eventStates: WireTableState[] = [];
  const table = new GameTable(
    {
      emitState: (state) => stateDeltas.push(state),
      emitGameEvents: (payload) => eventStates.push(payload.state),
      emitRulesChanged: () => {},
      emitError: () => {}
    },
    { persistRules: false, persistHistory: false, rollDice: () => 1 }
  );

  table.onConnect("s1", "tok1", "甲");
  table.onConnect("s2", "tok2", "乙");
  table.onSeatClaim("s1", 0);
  table.onSeatClaim("s2", 2);
  table.onRulesUpdate("s1", {
    takeoffRolls: [6],
    startingOnLaunch: 0,
    tornado: { ...getDefaultPreset().rules.tornado, enabled: false }
  });

  // Pre-game setup already accumulated multiple logs
  assert.ok(table.getState().logs.length >= 3);

  eventStates.length = 0;
  table.onSeatReady("s1", true);
  table.onSeatReady("s2", true);
  assert.equal(table.getState().phase, "playing");

  // Starting a game clears prior logs and sends full wire.logs with only the start entry
  const startState = eventStates[eventStates.length - 1];
  assert.ok(Array.isArray(startState.logs) && startState.logs.length === 1);
  assert.ok(startState.logs[0].text.includes("对局开始"));
  assert.equal(startState.logsAppend, undefined);
  assert.equal(table.getState().logs.length, 1);

  table.onAnimDone("s1");
  table.onAnimDone("s2");

  // Accumulate > 80 logs within one match (each roll=1 adds dice + no-move = 2 logs)
  for (let i = 0; i < 48; i++) {
    const active = table.getState().activeColorIdx;
    const sock = active === 0 ? "s1" : "s2";
    table.onGameRoll(sock);
    if (table.getState().subPhase === "animating") {
      table.onAnimDone("s1");
      table.onAnimDone("s2");
    }
  }
  const midLogs = table.getState().logs;
  assert.ok(midLogs.length > 80, `Expected >80 logs, got ${midLogs.length}`);

  // Restart clears previous-match logs and emits full wire.logs with just the restart reason
  stateDeltas.length = 0;
  table.onRequestRestart("s1");
  table.onRespondRestart("s2", true);
  assert.equal(table.getState().phase, "setup");
  const resetWire = stateDeltas[stateDeltas.length - 1];
  assert.ok(Array.isArray(resetWire.logs) && resetWire.logs.length === 1);
  assert.equal(resetWire.logsAppend, undefined);
  assert.equal(table.getState().logs.length, 1);

  // Starting another match clears the restart log and begins fresh again
  eventStates.length = 0;
  table.onSeatReady("s1", true);
  table.onSeatReady("s2", true);
  const startState2 = eventStates[eventStates.length - 1];
  assert.ok(Array.isArray(startState2.logs) && startState2.logs.length === 1);
  assert.ok(startState2.logs[0].text.includes("对局开始"));
  assert.equal(startState2.logsAppend, undefined);
  assert.equal(table.getState().logs.length, 1);
  table.onAnimDone("s1");
  table.onAnimDone("s2");

  // Clean up timers
  table.onRequestRestart("s1");
  table.onRespondRestart("s2", true);
});
