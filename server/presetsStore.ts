import fs from "node:fs";
import path from "node:path";
import type {
  AiStyle,
  ColorIdx,
  RulesConfig,
  RulesPreset,
  SeatMode,
  TornadoConfig
} from "../shared/types.js";

export interface PersistedSeatConfig {
  colorIdx: ColorIdx;
  mode: SeatMode;
  aiStrength: number;
  aiStyle: AiStyle;
}

const CUSTOM_PRESETS_PATH = path.resolve(process.cwd(), "presets", "custom-presets.json");
const LAST_RULES_PATH = path.resolve(process.cwd(), "presets", "last-rules.json");

export function cloneTornadoConfig(t: TornadoConfig): TornadoConfig {
  return { ...t };
}

export function cloneRules(rules: RulesConfig): RulesConfig {
  return {
    ...rules,
    takeoffRolls: [...rules.takeoffRolls],
    tornado: cloneTornadoConfig(rules.tornado)
  };
}

export const BUILT_IN_PRESETS: readonly RulesPreset[] = [
  {
    name: "QQ 经典版",
    description: "经典 6 起飞、叠机合击/同归于尽、跳飞与跳后再飞/飞后再跳、终点反弹、4 子获胜",
    builtIn: true,
    rules: {
      takeoffRolls: [6],
      startingOnLaunch: 0,
      extraRollOnSix: true,
      threeSixesPenalty: "return_last_piece",
      enableJump: true,
      enableFlight: true,
      allowJumpThenFly: true,
      allowFlyThenJump: true,
      enableAirCapture: true,
      stackEnabled: true,
      stackMovePolicy: "both",
      stackRoadblock: false,
      stackCombat: "majority_or_mutual",
      stackCanJump: true,
      stackCanFly: true,
      overshootRule: "bounce",
      piecesToWin: 4,
      winEndMode: "first_winner",
      animationSpeed: "normal",
      tornado: {
        enabled: false,
        spawnMode: "random_range",
        spawnIntervalMin: 2,
        spawnIntervalMax: 4,
        spawnProbability: 35,
        initialCount: 0,
        maxActive: 2,
        durationMode: "random_range",
        durationMin: 2,
        durationMax: 4,
        triggerOn: "land",
        consumeOnTrigger: false,
        allowSpawnOnOccupied: false,
        avoidSpecialTiles: true,
        driftPerRound: 0,
        effect: "random_ring",
        retreatMin: 3,
        retreatMax: 8,
        stackReaction: "scatter_all",
        triggerLandingEffects: true
      }
    }
  },
  {
    name: "纸质硬核版",
    description: "仅 6 起飞、严格精确进终点、叠子路障弹回、禁连跳连飞、叠机不可拆、4 子获胜",
    builtIn: true,
    rules: {
      takeoffRolls: [6],
      startingOnLaunch: 0,
      extraRollOnSix: true,
      threeSixesPenalty: "cancel_turn",
      enableJump: true,
      enableFlight: true,
      allowJumpThenFly: false,
      allowFlyThenJump: false,
      enableAirCapture: true,
      stackEnabled: true,
      stackMovePolicy: "together_only",
      stackRoadblock: true,
      stackCombat: "mutual_destroy",
      stackCanJump: false,
      stackCanFly: false,
      overshootRule: "exact_only",
      piecesToWin: 4,
      winEndMode: "first_winner",
      animationSpeed: "normal",
      tornado: {
        enabled: false,
        spawnMode: "fixed_rounds",
        spawnIntervalMin: 3,
        spawnIntervalMax: 3,
        spawnProbability: 30,
        initialCount: 0,
        maxActive: 2,
        durationMode: "fixed",
        durationMin: 3,
        durationMax: 3,
        triggerOn: "land",
        consumeOnTrigger: true,
        allowSpawnOnOccupied: false,
        avoidSpecialTiles: true,
        driftPerRound: 0,
        effect: "retreat_range",
        retreatMin: 4,
        retreatMax: 10,
        stackReaction: "peel_one",
        triggerLandingEffects: true
      }
    }
  },
  {
    name: "极速爽玩版",
    description: "5/6 起飞、开局 1 架待发、溢出直胜、2 子获胜、开启随机龙卷风",
    builtIn: true,
    rules: {
      takeoffRolls: [5, 6],
      startingOnLaunch: 1,
      extraRollOnSix: true,
      threeSixesPenalty: "none",
      enableJump: true,
      enableFlight: true,
      allowJumpThenFly: true,
      allowFlyThenJump: true,
      enableAirCapture: true,
      stackEnabled: true,
      stackMovePolicy: "both",
      stackRoadblock: false,
      stackCombat: "attacker_wins_all",
      stackCanJump: true,
      stackCanFly: true,
      overshootRule: "win_anyway",
      piecesToWin: 2,
      winEndMode: "first_winner",
      animationSpeed: "fast",
      tornado: {
        enabled: true,
        spawnMode: "fixed_rounds",
        spawnIntervalMin: 2,
        spawnIntervalMax: 3,
        spawnProbability: 50,
        initialCount: 2,
        maxActive: 4,
        durationMode: "random_range",
        durationMin: 3,
        durationMax: 5,
        triggerOn: "pass",
        consumeOnTrigger: false,
        allowSpawnOnOccupied: false,
        avoidSpecialTiles: true,
        driftPerRound: 1,
        effect: "random_ring",
        retreatMin: 3,
        retreatMax: 8,
        stackReaction: "scatter_all",
        triggerLandingEffects: true
      }
    }
  }
];

export function getDefaultPreset(): RulesPreset {
  const base = BUILT_IN_PRESETS[0];
  return {
    ...base,
    rules: cloneRules(base.rules)
  };
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function sanitizeTakeoffRolls(input: unknown, fallback: number[]): number[] {
  if (!Array.isArray(input)) return [...fallback];
  const valid = Array.from(
    new Set(
      input
        .map((n) => Math.round(Number(n)))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= 6)
    )
  ).sort((a, b) => a - b);
  return valid.length > 0 ? valid : [...fallback];
}

export function sanitizeRules(patch: Partial<RulesConfig>, base?: RulesConfig): RulesConfig {
  const src = base ? cloneRules(base) : cloneRules(BUILT_IN_PRESETS[0].rules);
  const tPatch = (patch.tornado ?? {}) as Partial<TornadoConfig>;

  const spawnIntervalMin = clampInt(tPatch.spawnIntervalMin, 1, 20, src.tornado.spawnIntervalMin);
  const spawnIntervalMax = Math.max(
    spawnIntervalMin,
    clampInt(tPatch.spawnIntervalMax, 1, 20, src.tornado.spawnIntervalMax)
  );

  const durationMin = clampInt(tPatch.durationMin, 1, 30, src.tornado.durationMin);
  const durationMax = Math.max(
    durationMin,
    clampInt(tPatch.durationMax, 1, 30, src.tornado.durationMax)
  );

  const retreatMin = clampInt(tPatch.retreatMin, 1, 20, src.tornado.retreatMin);
  const retreatMax = Math.max(
    retreatMin,
    clampInt(tPatch.retreatMax, 1, 20, src.tornado.retreatMax)
  );

  const tornado: TornadoConfig = {
    enabled: typeof tPatch.enabled === "boolean" ? tPatch.enabled : src.tornado.enabled,
    spawnMode:
      tPatch.spawnMode === "fixed_rounds" ||
      tPatch.spawnMode === "random_range" ||
      tPatch.spawnMode === "probability"
        ? tPatch.spawnMode
        : src.tornado.spawnMode,
    spawnIntervalMin,
    spawnIntervalMax,
    spawnProbability: clampInt(tPatch.spawnProbability, 0, 100, src.tornado.spawnProbability),
    initialCount: clampInt(tPatch.initialCount, 0, 12, src.tornado.initialCount),
    maxActive: clampInt(tPatch.maxActive, 1, 16, src.tornado.maxActive),
    durationMode:
      tPatch.durationMode === "fixed" ||
      tPatch.durationMode === "random_range" ||
      tPatch.durationMode === "permanent"
        ? tPatch.durationMode
        : src.tornado.durationMode,
    durationMin,
    durationMax,
    triggerOn:
      tPatch.triggerOn === "pass" || tPatch.triggerOn === "land"
        ? tPatch.triggerOn
        : src.tornado.triggerOn,
    consumeOnTrigger:
      typeof tPatch.consumeOnTrigger === "boolean"
        ? tPatch.consumeOnTrigger
        : src.tornado.consumeOnTrigger,
    allowSpawnOnOccupied:
      typeof tPatch.allowSpawnOnOccupied === "boolean"
        ? tPatch.allowSpawnOnOccupied
        : src.tornado.allowSpawnOnOccupied,
    avoidSpecialTiles:
      typeof tPatch.avoidSpecialTiles === "boolean"
        ? tPatch.avoidSpecialTiles
        : src.tornado.avoidSpecialTiles,
    driftPerRound: clampInt(tPatch.driftPerRound, 0, 3, src.tornado.driftPerRound),
    effect:
      tPatch.effect === "random_ring" ||
      tPatch.effect === "retreat_range" ||
      tPatch.effect === "back_to_hangar"
        ? tPatch.effect
        : src.tornado.effect,
    retreatMin,
    retreatMax,
    stackReaction:
      tPatch.stackReaction === "scatter_all" ||
      tPatch.stackReaction === "move_together" ||
      tPatch.stackReaction === "peel_one"
        ? tPatch.stackReaction
        : src.tornado.stackReaction,
    triggerLandingEffects:
      typeof tPatch.triggerLandingEffects === "boolean"
        ? tPatch.triggerLandingEffects
        : src.tornado.triggerLandingEffects
  };

  return {
    takeoffRolls:
      patch.takeoffRolls !== undefined
        ? sanitizeTakeoffRolls(patch.takeoffRolls, src.takeoffRolls)
        : [...src.takeoffRolls],
    startingOnLaunch: clampInt(patch.startingOnLaunch, 0, 1, src.startingOnLaunch),
    extraRollOnSix:
      typeof patch.extraRollOnSix === "boolean" ? patch.extraRollOnSix : src.extraRollOnSix,
    threeSixesPenalty:
      patch.threeSixesPenalty === "none" ||
      patch.threeSixesPenalty === "cancel_turn" ||
      patch.threeSixesPenalty === "return_last_piece" ||
      patch.threeSixesPenalty === "return_all_pieces"
        ? patch.threeSixesPenalty
        : src.threeSixesPenalty,
    enableJump: typeof patch.enableJump === "boolean" ? patch.enableJump : src.enableJump,
    enableFlight: typeof patch.enableFlight === "boolean" ? patch.enableFlight : src.enableFlight,
    allowJumpThenFly:
      typeof patch.allowJumpThenFly === "boolean"
        ? patch.allowJumpThenFly
        : src.allowJumpThenFly,
    allowFlyThenJump:
      typeof patch.allowFlyThenJump === "boolean"
        ? patch.allowFlyThenJump
        : src.allowFlyThenJump,
    enableAirCapture:
      typeof patch.enableAirCapture === "boolean"
        ? patch.enableAirCapture
        : src.enableAirCapture,
    stackEnabled:
      typeof patch.stackEnabled === "boolean" ? patch.stackEnabled : src.stackEnabled,
    stackMovePolicy:
      patch.stackMovePolicy === "both" ||
      patch.stackMovePolicy === "together_only" ||
      patch.stackMovePolicy === "single_only"
        ? patch.stackMovePolicy
        : src.stackMovePolicy,
    stackRoadblock:
      typeof patch.stackRoadblock === "boolean" ? patch.stackRoadblock : src.stackRoadblock,
    stackCombat:
      patch.stackCombat === "majority_or_mutual" ||
      patch.stackCombat === "mutual_destroy" ||
      patch.stackCombat === "peel_one" ||
      patch.stackCombat === "attacker_wins_all"
        ? patch.stackCombat
        : src.stackCombat,
    stackCanJump: typeof patch.stackCanJump === "boolean" ? patch.stackCanJump : src.stackCanJump,
    stackCanFly: typeof patch.stackCanFly === "boolean" ? patch.stackCanFly : src.stackCanFly,
    overshootRule:
      patch.overshootRule === "bounce" ||
      patch.overshootRule === "win_anyway" ||
      patch.overshootRule === "exact_only"
        ? patch.overshootRule
        : src.overshootRule,
    piecesToWin: clampInt(patch.piecesToWin, 2, 4, src.piecesToWin),
    winEndMode:
      patch.winEndMode === "first_winner" || patch.winEndMode === "play_until_last"
        ? patch.winEndMode
        : src.winEndMode,
    animationSpeed:
      patch.animationSpeed === "normal" || patch.animationSpeed === "fast"
        ? patch.animationSpeed
        : src.animationSpeed,
    tornado
  };
}

function readCustomPresets(): RulesPreset[] {
  try {
    if (!fs.existsSync(CUSTOM_PRESETS_PATH)) return [];
    const raw = fs.readFileSync(CUSTOM_PRESETS_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: RulesPreset[] = [];
    for (const item of parsed) {
      if (!item || typeof item.name !== "string" || !item.name.trim()) continue;
      if (BUILT_IN_PRESETS.some((p) => p.name === item.name.trim())) continue;
      out.push({
        name: item.name.trim(),
        description: typeof item.description === "string" ? item.description.trim() : "",
        builtIn: false,
        rules: sanitizeRules(item.rules ?? {})
      });
    }
    return out;
  } catch {
    return [];
  }
}

function writeCustomPresets(presets: RulesPreset[]): void {
  const dir = path.dirname(CUSTOM_PRESETS_PATH);
  fs.mkdirSync(dir, { recursive: true });
  const data = presets.map((p) => ({
    name: p.name,
    description: p.description,
    builtIn: false,
    rules: cloneRules(p.rules)
  }));
  fs.writeFileSync(CUSTOM_PRESETS_PATH, JSON.stringify(data, null, 2), "utf-8");
}

export function loadAllPresets(): RulesPreset[] {
  const builtIn = BUILT_IN_PRESETS.map((p) => ({
    ...p,
    rules: cloneRules(p.rules)
  }));
  const custom = readCustomPresets();
  return [...builtIn, ...custom];
}

export function saveCustomPreset(
  name: string,
  rules: RulesConfig,
  description = "自定义规则预设"
): RulesPreset {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new Error("预设名称不能为空");
  }
  if (trimmed.length > 24) {
    throw new Error("预设名称不能超过 24 个字符");
  }
  if (BUILT_IN_PRESETS.some((p) => p.name === trimmed)) {
    throw new Error("不能覆盖内置预设");
  }

  const preset: RulesPreset = {
    name: trimmed,
    description: description.trim().slice(0, 80) || "自定义规则预设",
    builtIn: false,
    rules: cloneRules(rules)
  };

  const existing = readCustomPresets();
  const idx = existing.findIndex((p) => p.name === trimmed);
  if (idx >= 0) {
    existing[idx] = preset;
  } else {
    existing.push(preset);
  }
  writeCustomPresets(existing);
  return preset;
}

export function deleteCustomPreset(name: string): boolean {
  const trimmed = name.trim();
  if (BUILT_IN_PRESETS.some((p) => p.name === trimmed)) {
    throw new Error("不能删除内置预设");
  }
  const existing = readCustomPresets();
  const next = existing.filter((p) => p.name !== trimmed);
  if (next.length === existing.length) {
    return false;
  }
  writeCustomPresets(next);
  return true;
}

function sanitizePersistedSeats(raw: unknown): PersistedSeatConfig[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const byColor = new Map<ColorIdx, PersistedSeatConfig>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const c = rec.colorIdx;
    if (c !== 0 && c !== 1 && c !== 2 && c !== 3) continue;
    const mode: SeatMode =
      rec.mode === "empty" || rec.mode === "human" || rec.mode === "ai"
        ? rec.mode
        : "empty";
    const aiStrength = clampInt(rec.aiStrength, 25, 100, 100);
    const aiStyle: AiStyle =
      rec.aiStyle === "balanced" ||
      rec.aiStyle === "aggressive" ||
      rec.aiStyle === "defensive"
        ? rec.aiStyle
        : "balanced";
    byColor.set(c, { colorIdx: c, mode, aiStrength, aiStyle });
  }
  if (byColor.size === 0) return null;
  return ([0, 1, 2, 3] as ColorIdx[]).map((colorIdx) => {
    return (
      byColor.get(colorIdx) ?? {
        colorIdx,
        mode: colorIdx === 0 || colorIdx === 2 ? "human" : "empty",
        aiStrength: 100,
        aiStyle: "balanced"
      }
    );
  });
}

export function loadLastRules(filePath = LAST_RULES_PATH): {
  rules: RulesConfig;
  activePresetName: string | null;
  seats: PersistedSeatConfig[] | null;
} | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf-8");
    const parsed = JSON.parse(raw) as {
      rules?: Partial<RulesConfig>;
      activePresetName?: unknown;
      seats?: unknown;
    };
    if (!parsed || typeof parsed !== "object" || !parsed.rules) return null;
    return {
      rules: sanitizeRules(parsed.rules),
      activePresetName:
        typeof parsed.activePresetName === "string" && parsed.activePresetName.trim()
          ? parsed.activePresetName.trim()
          : null,
      seats: sanitizePersistedSeats(parsed.seats)
    };
  } catch {
    return null;
  }
}

export function saveLastRules(
  rules: RulesConfig,
  activePresetName: string | null,
  seats?: PersistedSeatConfig[],
  filePath = LAST_RULES_PATH
): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const finalSeats =
    seats !== undefined ? seats : loadLastRules(filePath)?.seats ?? undefined;
  const payload: {
    rules: RulesConfig;
    activePresetName: string | null;
    seats?: PersistedSeatConfig[];
    updatedAt: string;
  } = {
    rules: cloneRules(rules),
    activePresetName: activePresetName ?? null,
    updatedAt: new Date().toISOString()
  };
  if (finalSeats && finalSeats.length > 0) {
    payload.seats = finalSeats.map((s) => ({ ...s }));
  }
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), "utf-8");
}
