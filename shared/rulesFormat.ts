import { COLOR_METAS } from "./board.js";
import type {
  AiStyle,
  MatchSeatSummary,
  OvershootRule,
  RulesConfig,
  StackCombat,
  StackMovePolicy,
  ThreeSixesPenalty,
  TornadoDurationMode,
  TornadoEffect,
  TornadoSpawnMode,
  TornadoStackReaction
} from "./types.js";

export interface RulesDetailItem {
  label: string;
  value: string;
}

export interface RulesDetailSection {
  title: string;
  items: RulesDetailItem[];
}

const AI_STYLE_LABELS: Record<AiStyle, string> = {
  balanced: "均衡",
  aggressive: "进攻",
  defensive: "稳健"
};

const THREE_SIXES_LABELS: Record<ThreeSixesPenalty, string> = {
  none: "无惩罚",
  cancel_turn: "取消本次行动",
  return_last_piece: "上一架退回机库",
  return_all_pieces: "所有飞机退回机库（不含已进终点）"
};

const STACK_POLICY_LABELS: Record<StackMovePolicy, string> = {
  both: "整叠+可拆",
  together_only: "必须整叠",
  single_only: "仅单架走"
};

const STACK_COMBAT_LABELS: Record<StackCombat, string> = {
  majority_or_mutual: "多撞少全胜，同数互毁",
  mutual_destroy: "双方全部同归于尽",
  peel_one: "仅击落对方 1 架",
  attacker_wins_all: "进攻方全部击落"
};

const OVERSHOOT_LABELS: Record<OvershootRule, string> = {
  bounce: "多出回弹",
  exact_only: "必须恰好",
  win_anyway: "超出也算进"
};

const TORNADO_SPAWN_LABELS: Record<TornadoSpawnMode, string> = {
  fixed_rounds: "固定间隔回合",
  random_range: "随机间隔区间",
  probability: "每回合概率刷出"
};

const TORNADO_DURATION_LABELS: Record<TornadoDurationMode, string> = {
  fixed: "固定回合数",
  random_range: "随机区间回合",
  permanent: "永久存在"
};

const TORNADO_EFFECT_LABELS: Record<TornadoEffect, string> = {
  random_ring: "随机传送至外环有效格",
  retreat_range: "后退随机步数",
  back_to_hangar: "直接吹回机库"
};

const TORNADO_STACK_LABELS: Record<TornadoStackReaction, string> = {
  scatter_all: "全员各自吹散",
  move_together: "整叠一起吹飞",
  peel_one: "仅吹飞最顶 1 架"
};

function boolText(val: boolean): string {
  return val ? "开启" : "关闭";
}

function rangeText(min: number, max: number, unit: string): string {
  return min === max ? `${min} ${unit}` : `${min}~${max} ${unit}`;
}

export function formatAiStyleName(style?: AiStyle): string {
  return AI_STYLE_LABELS[style ?? "balanced"] ?? "均衡";
}

export function formatSeatSummaryText(seat: MatchSeatSummary): string {
  const colorName = COLOR_METAS[seat.colorIdx].name;
  const strength = seat.aiStrength ?? 100;
  const styleName = formatAiStyleName(seat.aiStyle);
  if (seat.mode === "ai") {
    return `${colorName}(电脑 AI · 大师${strength}%/${styleName})`;
  }
  return `${colorName}(${seat.ownerName} · 托管:大师${strength}%/${styleName})`;
}

export function getRulesDetailSections(rules: RulesConfig): RulesDetailSection[] {
  const t = rules.tornado;
  const tornadoItems: RulesDetailItem[] = [
    { label: "总开关", value: boolText(t.enabled) }
  ];

  if (t.enabled) {
    tornadoItems.push(
      { label: "生成方式", value: TORNADO_SPAWN_LABELS[t.spawnMode] },
      {
        label: "生成间隔",
        value:
          t.spawnIntervalMin === t.spawnIntervalMax
            ? `每 ${t.spawnIntervalMin} 回合`
            : `${t.spawnIntervalMin}~${t.spawnIntervalMax} 回合`
      },
      { label: "生成概率", value: `${t.spawnProbability}%` },
      { label: "开局随机数量", value: `${t.initialCount} 个` },
      { label: "场上上限", value: `${t.maxActive} 个` },
      { label: "持续时间模式", value: TORNADO_DURATION_LABELS[t.durationMode] },
      {
        label: "持续回合",
        value:
          t.durationMode === "permanent"
            ? "永久存在"
            : rangeText(t.durationMin, t.durationMax, "回合")
      },
      { label: "触发时机", value: t.triggerOn === "pass" ? "经过即触发" : "停留触发" },
      { label: "触发后立即消散", value: boolText(t.consumeOnTrigger) },
      { label: "允许在有棋子格刷新", value: t.allowSpawnOnOccupied ? "允许" : "禁止" },
      { label: "避开特殊格", value: boolText(t.avoidSpecialTiles) },
      {
        label: "每回合最大漂移",
        value: t.driftPerRound === 0 ? "静止" : `${t.driftPerRound} 格`
      },
      { label: "吹飞效果", value: TORNADO_EFFECT_LABELS[t.effect] },
      { label: "后退步数范围", value: rangeText(t.retreatMin, t.retreatMax, "步") },
      { label: "叠子遇风反应", value: TORNADO_STACK_LABELS[t.stackReaction] },
      { label: "落点触发撞子/连环风", value: boolText(t.triggerLandingEffects) }
    );
  }

  return [
    {
      title: "基础与起飞",
      items: [
        { label: "起飞点数", value: `[${rules.takeoffRolls.join(", ")}]` },
        {
          label: "开局预置起飞点",
          value: rules.startingOnLaunch === 0 ? "全在机库" : `${rules.startingOnLaunch} 架就绪`
        },
        { label: "掷出 6 点再掷一次", value: boolText(rules.extraRollOnSix) },
        { label: "连续三个 6 惩罚", value: THREE_SIXES_LABELS[rules.threeSixesPenalty] },
        { label: "动画速度", value: rules.animationSpeed === "fast" ? "快速" : "标准" }
      ]
    },
    {
      title: "跳跃与飞行",
      items: [
        { label: "同色跳跃 (+4 格)", value: boolText(rules.enableJump) },
        { label: "飞跃捷径 (18→30)", value: boolText(rules.enableFlight) },
        { label: "跳后再飞 (14→18→30)", value: boolText(rules.allowJumpThenFly) },
        { label: "飞后再跳 (18→30→34)", value: boolText(rules.allowFlyThenJump) },
        { label: "飞行撞机 (空袭)", value: boolText(rules.enableAirCapture) }
      ]
    },
    {
      title: "叠子与战斗",
      items: [
        { label: "允许同格叠子", value: boolText(rules.stackEnabled) },
        { label: "我方叠子行动方式", value: STACK_POLICY_LABELS[rules.stackMovePolicy] },
        { label: "叠子形成路障", value: boolText(rules.stackRoadblock) },
        { label: "正面撞上叠子结算", value: STACK_COMBAT_LABELS[rules.stackCombat] },
        { label: "叠子允许跳跃", value: boolText(rules.stackCanJump) },
        { label: "叠子允许飞行", value: boolText(rules.stackCanFly) }
      ]
    },
    {
      title: "终点与胜利",
      items: [
        { label: "超出终点处理", value: OVERSHOOT_LABELS[rules.overshootRule] },
        { label: "获胜所需飞机数", value: `${rules.piecesToWin} 架` },
        {
          label: "有人获胜后",
          value: rules.winEndMode === "play_until_last" ? "继续决出剩余名次" : "首名获胜即结束"
        }
      ]
    },
    {
      title: "龙卷风系统",
      items: tornadoItems
    }
  ];
}

export function formatRulesFullTxtLines(rules: RulesConfig): string[] {
  const lines: string[] = [];
  for (const section of getRulesDetailSections(rules)) {
    lines.push(`  [${section.title}]`);
    for (const item of section.items) {
      lines.push(`    - ${item.label}：${item.value}`);
    }
  }
  return lines;
}
