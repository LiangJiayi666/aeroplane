import React, { useState } from "react";
import {
  SlidersHorizontal,
  X,
  Save,
  Trash2,
  ChevronDown,
  ChevronRight,
  Wind,
  Lock,
  Check,
  Sparkles,
  Layers,
  Zap,
  Dices,
  Trophy,
  Settings2,
  Bot
} from "lucide-react";
import type {
  AiLevel,
  AiStyle,
  AnimationSpeed,
  OvershootRule,
  RulesConfig,
  RulesPreset,
  StackCombat,
  StackMovePolicy,
  TablePhase,
  ThreeSixesPenalty,
  TornadoConfig,
  TornadoDurationMode,
  TornadoEffect,
  TornadoSpawnMode,
  TornadoStackReaction,
  TornadoTriggerOn,
  WinEndMode
} from "@shared/types";

interface RulesDrawerProps {
  open: boolean;
  phase: TablePhase;
  rules: RulesConfig;
  presets: RulesPreset[];
  activePresetName: string | null;
  onClose: () => void;
  onUpdateRules: (rules: Partial<RulesConfig>, summary?: string) => void;
  onApplyPreset: (name: string) => void;
  onSavePreset: (name: string, description?: string) => void;
  onDeletePreset: (name: string) => void;
}

function clampInt(raw: string, min: number, max: number, fallback: number): number {
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function ToggleRow({
  label,
  hint,
  checked,
  disabled,
  onChange
}: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className={`rule-toggle-row ${disabled ? "is-disabled" : ""}`}>
      <div className="rule-toggle-text">
        <span>{label}</span>
        {hint && <small>{hint}</small>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        className={`switch ${checked ? "is-on" : ""}`}
        onClick={() => !disabled && onChange(!checked)}
      >
        <span className="switch-thumb" />
      </button>
    </label>
  );
}

export const RulesDrawer: React.FC<RulesDrawerProps> = ({
  open,
  phase,
  rules,
  presets,
  activePresetName,
  onClose,
  onUpdateRules,
  onApplyPreset,
  onSavePreset,
  onDeletePreset
}) => {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [savingPreset, setSavingPreset] = useState(false);
  const [presetName, setPresetName] = useState("");
  const [presetDesc, setPresetDesc] = useState("");

  const isReadOnly = phase !== "setup";

  const patchRules = (patch: Partial<RulesConfig>, summary: string) => {
    if (isReadOnly) return;
    const next: RulesConfig = {
      ...rules,
      ...patch,
      takeoffRolls: patch.takeoffRolls
        ? [...patch.takeoffRolls].sort((a, b) => a - b)
        : [...rules.takeoffRolls],
      tornado: patch.tornado
        ? {
            ...rules.tornado,
            ...patch.tornado
          }
        : {
            ...rules.tornado
          }
    };
    onUpdateRules(next, summary);
  };

  const patchTornado = (patch: Partial<TornadoConfig>, summary: string) => {
    patchRules({ tornado: { ...rules.tornado, ...patch } }, summary);
  };

  const toggleTakeoffDie = (die: number) => {
    if (isReadOnly) return;
    const exists = rules.takeoffRolls.includes(die);
    if (exists && rules.takeoffRolls.length <= 1) return; // Keep at least 1 takeoff roll
    const next = exists
      ? rules.takeoffRolls.filter((d) => d !== die)
      : [...rules.takeoffRolls, die].sort((a, b) => a - b);
    patchRules({ takeoffRolls: next }, `起飞点数 → ${next.join(",")}`);
  };

  const setTakeoffQuick = (rolls: number[], label: string) => {
    patchRules({ takeoffRolls: rolls }, `起飞点数 → ${label}`);
  };

  const handleSavePreset = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = presetName.trim();
    if (!trimmed) return;
    onSavePreset(trimmed, presetDesc.trim() || undefined);
    setPresetName("");
    setPresetDesc("");
    setSavingPreset(false);
  };

  const isSameRolls = (target: number[]) =>
    rules.takeoffRolls.length === target.length &&
    target.every((v) => rules.takeoffRolls.includes(v));

  const t = rules.tornado;
  const aiLevel: AiLevel = rules.aiLevel ?? "master";
  const aiStyle: AiStyle = rules.aiStyle ?? "balanced";

  const aiLevelHints: Record<AiLevel, string> = {
    casual: "基础启发式：优先起飞、跳跃与撞子，适合轻松陪练",
    smart: "战术自适应：随规则评估起飞珍贵度、躲避叠子送死、计算龙卷风期望",
    master: "全局威胁图：推演跳飞与空袭威胁、路障防守、连6风险及终点策略"
  };

  const aiStyleHints: Record<AiStyle, string> = {
    balanced: "攻防平衡：随规则与局势动态权衡推进、叠子与避险",
    aggressive: "积极进攻：偏好追击击落与抢攻起飞，提高风险承受度",
    defensive: "稳健防守：优先避开威胁格、构筑路障与安全冲线"
  };

  if (!open) return null;

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} aria-hidden="true" />
      <aside className="rules-drawer" aria-label="规则设置">
        <div className="drawer-header">
          <div className="drawer-title-group">
            <SlidersHorizontal size={18} />
            <h2>规则工坊</h2>
            {isReadOnly && (
              <span className="readonly-chip">
                <Lock size={11} />
                只读
              </span>
            )}
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="关闭规则面板"
          >
            <X size={18} />
          </button>
        </div>

        <div className="drawer-body">
          {isReadOnly && (
            <div className="readonly-banner">
              <Lock size={14} />
              <span>对局进行中，当前规则仅供查阅，开新局后可继续调整。</span>
            </div>
          )}

          {/* Presets */}
          <div className="rule-group rule-group-presets">
            <div className="rule-group-head">
              <span className="rule-group-title">
                <Sparkles size={14} />
                预设方案
              </span>
              {!isReadOnly && (
                <button
                  type="button"
                  className="btn-xs btn-ghost"
                  onClick={() => setSavingPreset((v) => !v)}
                >
                  <Save size={12} />
                  {savingPreset ? "收起" : "保存当前"}
                </button>
              )}
            </div>

            <div className="preset-list">
              {presets.map((p) => {
                const isActive = activePresetName === p.name;
                return (
                  <div
                    key={p.name}
                    className={`preset-card ${isActive ? "is-active" : ""}`}
                  >
                    <button
                      type="button"
                      className="preset-select-btn"
                      disabled={isReadOnly}
                      onClick={() => onApplyPreset(p.name)}
                    >
                      <div className="preset-name-row">
                        <strong>{p.name}</strong>
                        {!p.builtIn && <span className="custom-tag">自定义</span>}
                        {isActive && <Check size={13} className="preset-check" />}
                      </div>
                      {p.description && <small>{p.description}</small>}
                    </button>
                    {!p.builtIn && !isReadOnly && (
                      <button
                        type="button"
                        className="preset-del-btn"
                        title={`删除预设「${p.name}」`}
                        onClick={() => onDeletePreset(p.name)}
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            {savingPreset && !isReadOnly && (
              <form className="save-preset-form" onSubmit={handleSavePreset}>
                <input
                  type="text"
                  maxLength={24}
                  placeholder="预设名称（如：宿舍欢乐局）"
                  value={presetName}
                  onChange={(e) => setPresetName(e.target.value)}
                  required
                />
                <input
                  type="text"
                  maxLength={60}
                  placeholder="简短说明（可选）"
                  value={presetDesc}
                  onChange={(e) => setPresetDesc(e.target.value)}
                />
                <div className="save-preset-actions">
                  <button
                    type="button"
                    className="btn-xs btn-ghost"
                    onClick={() => setSavingPreset(false)}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="btn-xs btn-primary"
                    disabled={!presetName.trim()}
                  >
                    <Save size={12} />
                    保存预设
                  </button>
                </div>
              </form>
            )}
          </div>

          {/* 1. Takeoff Rolls */}
          <div className="rule-group">
            <div className="rule-group-head">
              <span className="rule-group-title">
                <Dices size={14} />
                1. 起飞点数
              </span>
              <div className="quick-pills">
                <button
                  type="button"
                  disabled={isReadOnly}
                  className={`pill-btn ${isSameRolls([6]) ? "active" : ""}`}
                  onClick={() => setTakeoffQuick([6], "仅 6")}
                >
                  仅6
                </button>
                <button
                  type="button"
                  disabled={isReadOnly}
                  className={`pill-btn ${isSameRolls([5, 6]) ? "active" : ""}`}
                  onClick={() => setTakeoffQuick([5, 6], "5,6")}
                >
                  5,6
                </button>
                <button
                  type="button"
                  disabled={isReadOnly}
                  className={`pill-btn ${isSameRolls([2, 4, 6]) ? "active" : ""}`}
                  onClick={() => setTakeoffQuick([2, 4, 6], "2,4,6")}
                >
                  2,4,6
                </button>
              </div>
            </div>
            <div className="dice-toggle-grid">
              {[1, 2, 3, 4, 5, 6].map((n) => {
                const selected = rules.takeoffRolls.includes(n);
                return (
                  <button
                    key={n}
                    type="button"
                    disabled={isReadOnly}
                    className={`die-toggle-btn ${selected ? "is-on" : ""}`}
                    onClick={() => toggleTakeoffDie(n)}
                  >
                    {n}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. Orthogonal Stacking & Combat */}
          <div className="rule-group">
            <div className="rule-group-head">
              <span className="rule-group-title">
                <Layers size={14} />
                2. 叠子与战斗
              </span>
            </div>
            <ToggleRow
              label="允许同格叠子"
              hint="关闭则同格飞机各自独立行动"
              checked={rules.stackEnabled}
              disabled={isReadOnly}
              onChange={(v) =>
                patchRules({ stackEnabled: v }, `同格叠子 → ${v ? "开启" : "关闭"}`)
              }
            />

            {rules.stackEnabled && (
              <>
                <div className="rule-sub-field">
                  <label>我方叠子行动方式</label>
                  <div className="segmented-row">
                    {(
                      [
                        { v: "both", l: "整叠+可拆" },
                        { v: "together_only", l: "必须整叠" },
                        { v: "single_only", l: "仅单架走" }
                      ] as Array<{ v: StackMovePolicy; l: string }>
                    ).map((opt) => (
                      <button
                        key={opt.v}
                        type="button"
                        disabled={isReadOnly}
                        className={`seg-btn ${rules.stackMovePolicy === opt.v ? "active" : ""}`}
                        onClick={() =>
                          patchRules({ stackMovePolicy: opt.v }, `叠子行动 → ${opt.l}`)
                        }
                      >
                        {opt.l}
                      </button>
                    ))}
                  </div>
                </div>

                <ToggleRow
                  label="叠子形成路障（阻挡越过）"
                  hint="步数超出叠子格时碰墙原路弹回；刚好落在该格则必须交战"
                  checked={rules.stackRoadblock}
                  disabled={isReadOnly}
                  onChange={(v) =>
                    patchRules(
                      { stackRoadblock: v },
                      `叠子路障 → ${v ? "开启" : "关闭"}`
                    )
                  }
                />

                <div className="rule-sub-field">
                  <label>正面撞上叠子结算</label>
                  <select
                    disabled={isReadOnly}
                    value={rules.stackCombat}
                    onChange={(e) => {
                      const val = e.target.value as StackCombat;
                      const names: Record<StackCombat, string> = {
                        majority_or_mutual: "多撞少全胜，同数互毁",
                        mutual_destroy: "双方全部同归于尽",
                        peel_one: "仅击落对方 1 架",
                        attacker_wins_all: "进攻方全部击落"
                      };
                      patchRules({ stackCombat: val }, `叠子结算 → ${names[val]}`);
                    }}
                  >
                    <option value="majority_or_mutual">多撞少全胜，同数互毁</option>
                    <option value="mutual_destroy">双方全部同归于尽</option>
                    <option value="peel_one">仅击落对方 1 架</option>
                    <option value="attacker_wins_all">进攻方全部击落</option>
                  </select>
                </div>
              </>
            )}
          </div>

          {/* 3. Jump & Flight */}
          <div className="rule-group">
            <div className="rule-group-head">
              <span className="rule-group-title">
                <Zap size={14} />
                3. 跳跃、飞行与空袭
              </span>
            </div>
            <ToggleRow
              label="同色跳跃 (+4 格)"
              checked={rules.enableJump}
              disabled={isReadOnly}
              onChange={(v) =>
                patchRules({ enableJump: v }, `同色跳跃 → ${v ? "开启" : "关闭"}`)
              }
            />
            <ToggleRow
              label="飞跃捷径 (18→30)"
              checked={rules.enableFlight}
              disabled={isReadOnly}
              onChange={(v) =>
                patchRules({ enableFlight: v }, `飞跃捷径 → ${v ? "开启" : "关闭"}`)
              }
            />
            <ToggleRow
              label="允许跳后再飞 (14→18→30)"
              checked={rules.allowJumpThenFly}
              disabled={isReadOnly || !rules.enableJump || !rules.enableFlight}
              onChange={(v) =>
                patchRules(
                  { allowJumpThenFly: v },
                  `跳后再飞 → ${v ? "开启" : "关闭"}`
                )
              }
            />
            <ToggleRow
              label="允许飞后再跳 (18→30→34)"
              checked={rules.allowFlyThenJump}
              disabled={isReadOnly || !rules.enableJump || !rules.enableFlight}
              onChange={(v) =>
                patchRules(
                  { allowFlyThenJump: v },
                  `飞后再跳 → ${v ? "开启" : "关闭"}`
                )
              }
            />
            <ToggleRow
              label="飞行撞机 (空袭)"
              hint="飞越对手跑道第 3 格时击落该格敌机"
              checked={rules.enableAirCapture}
              disabled={isReadOnly || !rules.enableFlight}
              onChange={(v) =>
                patchRules(
                  { enableAirCapture: v },
                  `飞行空袭 → ${v ? "开启" : "关闭"}`
                )
              }
            />
          </div>

          {/* 4. Extra roll on 6 & Three sixes */}
          <div className="rule-group">
            <div className="rule-group-head">
              <span className="rule-group-title">
                <Dices size={14} />
                4. 掷出 6 点与连 6
              </span>
            </div>
            <ToggleRow
              label="掷出 6 点奖励再掷一次"
              checked={rules.extraRollOnSix}
              disabled={isReadOnly}
              onChange={(v) =>
                patchRules({ extraRollOnSix: v }, `6点再掷 → ${v ? "开启" : "关闭"}`)
              }
            />
            <div className="rule-sub-field">
              <label>连续三个 6 惩罚</label>
              <select
                disabled={isReadOnly || !rules.extraRollOnSix}
                value={rules.threeSixesPenalty}
                onChange={(e) => {
                  const val = e.target.value as ThreeSixesPenalty;
                  const names: Record<ThreeSixesPenalty, string> = {
                    none: "无惩罚",
                    cancel_turn: "取消本次行动",
                    return_last_piece: "上一架飞机退回机库",
                    return_all_pieces: "所有飞机退回机库"
                  };
                  patchRules(
                    { threeSixesPenalty: val },
                    `三连6惩罚 → ${names[val]}`
                  );
                }}
              >
                <option value="none">无惩罚</option>
                <option value="cancel_turn">取消本回合移动</option>
                <option value="return_last_piece">上一架移动的飞机退回机库</option>
                <option value="return_all_pieces">所有飞机退回机库（不含已进终点）</option>
              </select>
            </div>
          </div>

          {/* 5. Overshoot & Win */}
          <div className="rule-group">
            <div className="rule-group-head">
              <span className="rule-group-title">
                <Trophy size={14} />
                5. 终点与胜利条件
              </span>
            </div>
            <div className="segmented-row">
              {(
                [
                  { v: "bounce", l: "多出回弹" },
                  { v: "exact_only", l: "必须恰好" },
                  { v: "win_anyway", l: "超出也算进" }
                ] as Array<{ v: OvershootRule; l: string }>
              ).map((opt) => (
                <button
                  key={opt.v}
                  type="button"
                  disabled={isReadOnly}
                  className={`seg-btn ${rules.overshootRule === opt.v ? "active" : ""}`}
                  onClick={() =>
                    patchRules({ overshootRule: opt.v }, `终点规则 → ${opt.l}`)
                  }
                >
                  {opt.l}
                </button>
              ))}
            </div>
            <div className="rule-sub-field inline">
              <label>获胜所需飞机数</label>
              <div className="segmented-row compact">
                {[2, 3, 4].map((cnt) => (
                  <button
                    key={cnt}
                    type="button"
                    disabled={isReadOnly}
                    className={`seg-btn ${rules.piecesToWin === cnt ? "active" : ""}`}
                    onClick={() =>
                      patchRules({ piecesToWin: cnt }, `胜利机数 → ${cnt} 架`)
                    }
                  >
                    {cnt} 架
                  </button>
                ))}
              </div>
            </div>
            <div className="rule-sub-field">
              <label>有人获胜后</label>
              <div className="segmented-row">
                {(
                  [
                    { v: "first_winner", l: "首名获胜即结束" },
                    { v: "play_until_last", l: "继续决出剩余名次" }
                  ] as Array<{ v: WinEndMode; l: string }>
                ).map((opt) => (
                  <button
                    key={opt.v}
                    type="button"
                    disabled={isReadOnly}
                    className={`seg-btn ${rules.winEndMode === opt.v ? "active" : ""}`}
                    onClick={() =>
                      patchRules({ winEndMode: opt.v }, `完赛结算 → ${opt.l}`)
                    }
                  >
                    {opt.l}
                  </button>
                ))}
              </div>
              <small className="rule-hint-note">
                已完赛阵营自动跳过回合，直到只剩 1 家未完赛才结算
              </small>
            </div>
          </div>

          {/* 6. Tornado System */}
          <div className="rule-group rule-group-tornado">
            <div className="rule-group-head">
              <span className="rule-group-title">
                <Wind size={14} />
                6. 龙卷风系统
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={t.enabled}
                disabled={isReadOnly}
                className={`switch ${t.enabled ? "is-on" : ""}`}
                onClick={() =>
                  !isReadOnly &&
                  patchTornado(
                    { enabled: !t.enabled },
                    `龙卷风 → ${!t.enabled ? "开启" : "关闭"}`
                  )
                }
              >
                <span className="switch-thumb" />
              </button>
            </div>

            <div className={t.enabled ? "" : "tornado-disabled-block"}>
              <div className="rule-sub-field">
                <label>生成方式</label>
                <select
                  disabled={isReadOnly || !t.enabled}
                  value={t.spawnMode}
                  onChange={(e) => {
                    const val = e.target.value as TornadoSpawnMode;
                    patchTornado({ spawnMode: val }, `龙卷风生成方式已调整`);
                  }}
                >
                  <option value="fixed_rounds">固定间隔回合</option>
                  <option value="random_range">随机间隔区间</option>
                  <option value="probability">每回合概率刷出</option>
                </select>
              </div>

              {t.spawnMode === "fixed_rounds" && (
                <div className="rule-sub-field inline">
                  <label>每 N 回合生成</label>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    disabled={isReadOnly || !t.enabled}
                    value={t.spawnIntervalMin}
                    onChange={(e) => {
                      const v = clampInt(e.target.value, 1, 20, t.spawnIntervalMin);
                      patchTornado(
                        { spawnIntervalMin: v, spawnIntervalMax: v },
                        `龙卷风间隔 → ${v} 回合`
                      );
                    }}
                  />
                </div>
              )}

              {t.spawnMode === "random_range" && (
                <div className="rule-sub-field inline">
                  <label>间隔范围（回合）</label>
                  <div className="range-inputs">
                    <input
                      type="number"
                      min={1}
                      max={20}
                      disabled={isReadOnly || !t.enabled}
                      value={t.spawnIntervalMin}
                      onChange={(e) => {
                        const v = clampInt(e.target.value, 1, 20, t.spawnIntervalMin);
                        patchTornado(
                          {
                            spawnIntervalMin: v,
                            spawnIntervalMax: Math.max(v, t.spawnIntervalMax)
                          },
                          "龙卷风间隔已调整"
                        );
                      }}
                    />
                    <span>~</span>
                    <input
                      type="number"
                      min={1}
                      max={20}
                      disabled={isReadOnly || !t.enabled}
                      value={t.spawnIntervalMax}
                      onChange={(e) => {
                        const v = clampInt(e.target.value, 1, 20, t.spawnIntervalMax);
                        patchTornado(
                          {
                            spawnIntervalMin: Math.min(t.spawnIntervalMin, v),
                            spawnIntervalMax: v
                          },
                          "龙卷风间隔已调整"
                        );
                      }}
                    />
                  </div>
                </div>
              )}

              {t.spawnMode === "probability" && (
                <div className="rule-sub-field inline">
                  <label>每回合概率 (%)</label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    disabled={isReadOnly || !t.enabled}
                    value={t.spawnProbability}
                    onChange={(e) => {
                      const v = clampInt(e.target.value, 0, 100, t.spawnProbability);
                      patchTornado({ spawnProbability: v }, `龙卷风概率 → ${v}%`);
                    }}
                  />
                </div>
              )}

              <div className="rule-two-col">
                <div className="rule-sub-field">
                  <label>开局随机数量</label>
                  <input
                    type="number"
                    min={0}
                    max={8}
                    disabled={isReadOnly || !t.enabled}
                    value={t.initialCount}
                    onChange={(e) => {
                      const v = clampInt(e.target.value, 0, 8, t.initialCount);
                      patchTornado({ initialCount: v }, `开局龙卷风 → ${v}`);
                    }}
                  />
                </div>
                <div className="rule-sub-field">
                  <label>场上上限</label>
                  <input
                    type="number"
                    min={1}
                    max={12}
                    disabled={isReadOnly || !t.enabled}
                    value={t.maxActive}
                    onChange={(e) => {
                      const v = clampInt(e.target.value, 1, 12, t.maxActive);
                      patchTornado({ maxActive: v }, `龙卷风上限 → ${v}`);
                    }}
                  />
                </div>
              </div>

              <div className="rule-sub-field">
                <label>持续时间模式</label>
                <select
                  disabled={isReadOnly || !t.enabled}
                  value={t.durationMode}
                  onChange={(e) =>
                    patchTornado(
                      { durationMode: e.target.value as TornadoDurationMode },
                      "龙卷风持续模式已调整"
                    )
                  }
                >
                  <option value="fixed">固定回合数</option>
                  <option value="random_range">随机区间回合</option>
                  <option value="permanent">永久存在</option>
                </select>
              </div>

              {t.durationMode === "fixed" && (
                <div className="rule-sub-field inline">
                  <label>持续回合</label>
                  <input
                    type="number"
                    min={1}
                    max={30}
                    disabled={isReadOnly || !t.enabled}
                    value={t.durationMin}
                    onChange={(e) => {
                      const v = clampInt(e.target.value, 1, 30, t.durationMin);
                      patchTornado(
                        { durationMin: v, durationMax: v },
                        `龙卷风持续 → ${v} 回合`
                      );
                    }}
                  />
                </div>
              )}

              {t.durationMode === "random_range" && (
                <div className="rule-sub-field inline">
                  <label>持续区间（回合）</label>
                  <div className="range-inputs">
                    <input
                      type="number"
                      min={1}
                      max={30}
                      disabled={isReadOnly || !t.enabled}
                      value={t.durationMin}
                      onChange={(e) => {
                        const v = clampInt(e.target.value, 1, 30, t.durationMin);
                        patchTornado(
                          {
                            durationMin: v,
                            durationMax: Math.max(v, t.durationMax)
                          },
                          "龙卷风持续时间已调整"
                        );
                      }}
                    />
                    <span>~</span>
                    <input
                      type="number"
                      min={1}
                      max={30}
                      disabled={isReadOnly || !t.enabled}
                      value={t.durationMax}
                      onChange={(e) => {
                        const v = clampInt(e.target.value, 1, 30, t.durationMax);
                        patchTornado(
                          {
                            durationMin: Math.min(t.durationMin, v),
                            durationMax: v
                          },
                          "龙卷风持续时间已调整"
                        );
                      }}
                    />
                  </div>
                </div>
              )}

              <div className="rule-sub-field">
                <label>触发时机</label>
                <div className="segmented-row">
                  {(
                    [
                      { v: "land", l: "停留触发" },
                      { v: "pass", l: "经过即触发" }
                    ] as Array<{ v: TornadoTriggerOn; l: string }>
                  ).map((opt) => (
                    <button
                      key={opt.v}
                      type="button"
                      disabled={isReadOnly || !t.enabled}
                      className={`seg-btn ${t.triggerOn === opt.v ? "active" : ""}`}
                      onClick={() =>
                        patchTornado({ triggerOn: opt.v }, `龙卷风触发 → ${opt.l}`)
                      }
                    >
                      {opt.l}
                    </button>
                  ))}
                </div>
              </div>

              <div className="rule-sub-field">
                <label>吹飞效果</label>
                <select
                  disabled={isReadOnly || !t.enabled}
                  value={t.effect}
                  onChange={(e) =>
                    patchTornado(
                      { effect: e.target.value as TornadoEffect },
                      "龙卷风吹飞效果已调整"
                    )
                  }
                >
                  <option value="random_ring">随机传送至外环有效格</option>
                  <option value="retreat_range">后退随机步数</option>
                  <option value="back_to_hangar">直接吹回机库</option>
                </select>
              </div>

              {t.effect === "retreat_range" && (
                <div className="rule-sub-field inline">
                  <label>后退步数范围</label>
                  <div className="range-inputs">
                    <input
                      type="number"
                      min={1}
                      max={20}
                      disabled={isReadOnly || !t.enabled}
                      value={t.retreatMin}
                      onChange={(e) => {
                        const v = clampInt(e.target.value, 1, 20, t.retreatMin);
                        patchTornado(
                          { retreatMin: v, retreatMax: Math.max(v, t.retreatMax) },
                          "龙卷风后退步数已调整"
                        );
                      }}
                    />
                    <span>~</span>
                    <input
                      type="number"
                      min={1}
                      max={20}
                      disabled={isReadOnly || !t.enabled}
                      value={t.retreatMax}
                      onChange={(e) => {
                        const v = clampInt(e.target.value, 1, 20, t.retreatMax);
                        patchTornado(
                          { retreatMin: Math.min(t.retreatMin, v), retreatMax: v },
                          "龙卷风后退步数已调整"
                        );
                      }}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* 7. Computer AI Strategy */}
          <div className="rule-group">
            <div className="rule-group-head">
              <span className="rule-group-title">
                <Bot size={14} />
                7. 电脑 AI 策略
              </span>
            </div>

            <div className="rule-sub-field">
              <label>AI 强度</label>
              <div className="segmented-row">
                {(
                  [
                    { v: "casual", l: "休闲" },
                    { v: "smart", l: "进阶" },
                    { v: "master", l: "大师" }
                  ] as Array<{ v: AiLevel; l: string }>
                ).map((opt) => (
                  <button
                    key={opt.v}
                    type="button"
                    disabled={isReadOnly}
                    className={`seg-btn ${aiLevel === opt.v ? "active" : ""}`}
                    onClick={() =>
                      patchRules({ aiLevel: opt.v }, `AI 强度 → ${opt.l}`)
                    }
                  >
                    {opt.l}
                  </button>
                ))}
              </div>
              <small className="rule-hint-note">{aiLevelHints[aiLevel]}</small>
            </div>

            <div className="rule-sub-field">
              <label>AI 风格</label>
              <div className="segmented-row">
                {(
                  [
                    { v: "balanced", l: "均衡" },
                    { v: "aggressive", l: "进攻" },
                    { v: "defensive", l: "稳健" }
                  ] as Array<{ v: AiStyle; l: string }>
                ).map((opt) => (
                  <button
                    key={opt.v}
                    type="button"
                    disabled={isReadOnly}
                    className={`seg-btn ${aiStyle === opt.v ? "active" : ""}`}
                    onClick={() =>
                      patchRules({ aiStyle: opt.v }, `AI 风格 → ${opt.l}`)
                    }
                  >
                    {opt.l}
                  </button>
                ))}
              </div>
              <small className="rule-hint-note">{aiStyleHints[aiStyle]}</small>
            </div>
          </div>

          {/* Collapsible Advanced Drawer */}
          <div className="rule-group rule-group-advanced">
            <button
              type="button"
              className="advanced-toggle-btn"
              onClick={() => setAdvancedOpen((v) => !v)}
            >
              <span className="rule-group-title">
                <Settings2 size={14} />
                高级参数
              </span>
              {advancedOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
            </button>

            {advancedOpen && (
              <div className="advanced-content">
                <div className="rule-sub-field inline">
                  <label>开局预置起飞点机数</label>
                  <div className="segmented-row compact">
                    {[0, 1].map((n) => (
                      <button
                        key={n}
                        type="button"
                        disabled={isReadOnly}
                        className={`seg-btn ${rules.startingOnLaunch === n ? "active" : ""}`}
                        onClick={() =>
                          patchRules(
                            { startingOnLaunch: n },
                            `开局起飞点 → ${n} 架`
                          )
                        }
                      >
                        {n === 0 ? "全在机库" : "1 架就绪"}
                      </button>
                    ))}
                  </div>
                </div>

                <ToggleRow
                  label="叠子允许跳跃"
                  checked={rules.stackCanJump}
                  disabled={
                    isReadOnly ||
                    !rules.stackEnabled ||
                    rules.stackMovePolicy === "single_only"
                  }
                  onChange={(v) =>
                    patchRules(
                      { stackCanJump: v },
                      `叠子跳跃 → ${v ? "开启" : "关闭"}`
                    )
                  }
                />
                <ToggleRow
                  label="叠子允许飞行"
                  checked={rules.stackCanFly}
                  disabled={
                    isReadOnly ||
                    !rules.stackEnabled ||
                    rules.stackMovePolicy === "single_only"
                  }
                  onChange={(v) =>
                    patchRules(
                      { stackCanFly: v },
                      `叠子飞行 → ${v ? "开启" : "关闭"}`
                    )
                  }
                />
                <ToggleRow
                  label="允许在有棋子的格刷龙卷风"
                  hint="关闭后龙卷风仅在空格生成"
                  checked={t.allowSpawnOnOccupied}
                  disabled={isReadOnly || !t.enabled}
                  onChange={(v) =>
                    patchTornado(
                      { allowSpawnOnOccupied: v },
                      `占格刷新 → ${v ? "允许" : "禁止"}`
                    )
                  }
                />
                <ToggleRow
                  label="龙卷风避开特殊格"
                  hint="避开起飞航线端点与跑道入口"
                  checked={t.avoidSpecialTiles}
                  disabled={isReadOnly || !t.enabled}
                  onChange={(v) =>
                    patchTornado(
                      { avoidSpecialTiles: v },
                      `避开特殊格 → ${v ? "开启" : "关闭"}`
                    )
                  }
                />
                <div className="rule-sub-field inline">
                  <label>每回合最大漂移格数</label>
                  <div className="segmented-row compact">
                    {[0, 1, 2, 3].map((d) => (
                      <button
                        key={d}
                        type="button"
                        disabled={isReadOnly || !t.enabled}
                        className={`seg-btn ${t.driftPerRound === d ? "active" : ""}`}
                        onClick={() =>
                          patchTornado(
                            { driftPerRound: d },
                            `龙卷风漂移 → ${d === 0 ? "静止" : `${d} 格`}`
                          )
                        }
                      >
                        {d === 0 ? "静止" : d}
                      </button>
                    ))}
                  </div>
                </div>
                <ToggleRow
                  label="触发后立即消散"
                  checked={t.consumeOnTrigger}
                  disabled={isReadOnly || !t.enabled}
                  onChange={(v) =>
                    patchTornado(
                      { consumeOnTrigger: v },
                      `触发后消散 → ${v ? "开启" : "关闭"}`
                    )
                  }
                />
                <div className="rule-sub-field">
                  <label>叠子遇风反应</label>
                  <select
                    disabled={isReadOnly || !t.enabled}
                    value={t.stackReaction}
                    onChange={(e) =>
                      patchTornado(
                        { stackReaction: e.target.value as TornadoStackReaction },
                        "叠子遇风反应已调整"
                      )
                    }
                  >
                    <option value="scatter_all">全员各自吹散</option>
                    <option value="move_together">整叠一起吹飞</option>
                    <option value="peel_one">仅吹飞最顶 1 架</option>
                  </select>
                </div>
                <ToggleRow
                  label="落点触发撞子/连环风"
                  checked={t.triggerLandingEffects}
                  disabled={isReadOnly || !t.enabled}
                  onChange={(v) =>
                    patchTornado(
                      { triggerLandingEffects: v },
                      `吹飞落点效果 → ${v ? "开启" : "关闭"}`
                    )
                  }
                />
                <div className="rule-sub-field inline">
                  <label>动画速度</label>
                  <div className="segmented-row compact">
                    {(
                      [
                        { v: "normal", l: "标准" },
                        { v: "fast", l: "快速" }
                      ] as Array<{ v: AnimationSpeed; l: string }>
                    ).map((opt) => (
                      <button
                        key={opt.v}
                        type="button"
                        disabled={isReadOnly}
                        className={`seg-btn ${rules.animationSpeed === opt.v ? "active" : ""}`}
                        onClick={() =>
                          patchRules(
                            { animationSpeed: opt.v },
                            `动画速度 → ${opt.l}`
                          )
                        }
                      >
                        {opt.l}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </aside>
    </>
  );
};
