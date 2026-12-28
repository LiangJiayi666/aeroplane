import React from "react";
import {
  Dices,
  Plane,
  Eye,
  Clock,
  Layers,
  Split,
  Sparkles,
  Crosshair,
  Wind,
  Trophy,
  RotateCcw,
  Zap,
  X,
  Bot
} from "lucide-react";
import { COLOR_METAS } from "@shared/board";
import type {
  ActiveTornado,
  AiStyle,
  ColorIdx,
  LegalMoveOption,
  Piece,
  RulesConfig,
  SeatState,
  TablePhase,
  TurnSubPhase
} from "@shared/types";
import type { VisualFxState } from "../hooks/useGameSocket";

interface ControlDockProps {
  phase: TablePhase;
  subPhase: TurnSubPhase;
  rules: RulesConfig;
  seats: SeatState[];
  pieces: Piece[];
  rankings: ColorIdx[];
  mySeatColor: ColorIdx | null;
  activeColorIdx: ColorIdx | null;
  lastRoll: number | null;
  consecutiveSixes: number;
  legalMoves: LegalMoveOption[];
  isAnimating: boolean;
  isMyTurnToRoll: boolean;
  isMyTurnToMove: boolean;
  isAutoPlay: boolean;
  hoveredMoveId: string | null;
  selectedStackNodeId: string | null;
  fx: VisualFxState;
  connected: boolean;
  highlightTornados: boolean;
  activeTornados: ActiveTornado[];
  onRollDice: () => void;
  onChooseMove: (moveId: string) => void;
  onHoverMove: (moveId: string | null) => void;
  onSelectStackNode: (nodeId: string) => void;
  onClearStackSelection: () => void;
  onToggleAutoPlay: (autoPlay: boolean) => void;
  onSetSeatAiConfig: (colorIdx: ColorIdx, config: { aiStrength?: number; aiStyle?: AiStyle }) => void;
}

const PIP_MAP: Record<number, Array<[number, number]>> = {
  1: [[50, 50]],
  2: [
    [28, 28],
    [72, 72]
  ],
  3: [
    [26, 26],
    [50, 50],
    [74, 74]
  ],
  4: [
    [28, 28],
    [72, 28],
    [28, 72],
    [72, 72]
  ],
  5: [
    [26, 26],
    [74, 26],
    [50, 50],
    [26, 74],
    [74, 74]
  ],
  6: [
    [28, 24],
    [72, 24],
    [28, 50],
    [72, 50],
    [28, 76],
    [72, 76]
  ]
};

function DiceFace({
  value,
  rolling
}: {
  value: number | null;
  rolling: boolean;
}) {
  const displayVal = value && value >= 1 && value <= 6 ? value : 6;
  const pips = PIP_MAP[displayVal] ?? PIP_MAP[6];
  const wineFill = COLOR_METAS[0].fill;
  return (
    <div className={`dice-cube ${rolling ? "is-rolling" : ""} ${value === null ? "is-idle" : ""}`}>
      <svg viewBox="0 0 100 100" className="dice-svg" aria-hidden="true">
        <rect
          x="5"
          y="5"
          width="90"
          height="90"
          rx="18"
          fill="#FFFFFF"
          stroke="#CFC9BE"
          strokeWidth="4"
        />
        {pips.map(([cx, cy], idx) => (
          <circle
            key={idx}
            cx={cx}
            cy={cy}
            r={displayVal === 1 ? 13 : 9.5}
            fill={displayVal === 1 || displayVal === 4 ? wineFill : "#232026"}
          />
        ))}
      </svg>
    </div>
  );
}

function getPieceStatusLabel(piece: Piece): { label: string; badgeClass: string } {
  switch (piece.state) {
    case "hangar":
      return { label: "机库", badgeClass: "ps-hangar" };
    case "launch":
      return { label: "起飞", badgeClass: "ps-launch" };
    case "track":
      return { label: `赛道 ${piece.relStep}`, badgeClass: "ps-track" };
    case "home":
      return { label: `跑道 ${piece.relStep - 50}`, badgeClass: "ps-home" };
    case "goal":
      return { label: "抵达", badgeClass: "ps-goal" };
  }
}

export const ControlDock: React.FC<ControlDockProps> = ({
  phase,
  subPhase,
  rules,
  seats,
  pieces,
  rankings,
  mySeatColor,
  activeColorIdx,
  lastRoll,
  consecutiveSixes,
  legalMoves,
  isAnimating,
  isMyTurnToRoll,
  isMyTurnToMove,
  isAutoPlay,
  hoveredMoveId,
  selectedStackNodeId,
  fx,
  connected,
  highlightTornados,
  activeTornados,
  onRollDice,
  onChooseMove,
  onHoverMove,
  onSelectStackNode,
  onClearStackSelection,
  onToggleAutoPlay,
  onSetSeatAiConfig
}) => {
  const themeColorIdx: ColorIdx =
    mySeatColor !== null ? mySeatColor : activeColorIdx !== null ? activeColorIdx : 0;
  const themeMeta = COLOR_METAS[themeColorIdx];
  const activeSeat = activeColorIdx !== null ? seats[activeColorIdx] : null;
  const activeMeta = activeColorIdx !== null ? COLOR_METAS[activeColorIdx] : null;

  const isMyTurn = isMyTurnToRoll || isMyTurnToMove;
  const isRolling = fx.rollingDice !== null;
  const shownDiceValue = isRolling ? fx.rollingDice!.value : lastRoll;

  const myPieces = pieces
    .filter((p) => p.colorIdx === themeColorIdx)
    .sort((a, b) => a.pieceIndex - b.pieceIndex);

  const selectedNodeMoves = selectedStackNodeId
    ? legalMoves.filter((m) => m.fromNodeId === selectedStackNodeId)
    : [];
  const stackMoveOption = selectedNodeMoves.find((m) => m.kind === "move_stack");
  const splitMoveOption = selectedNodeMoves.find((m) => m.kind === "split_stack");
  const showStackChooser =
    isMyTurnToMove && selectedNodeMoves.length > 1 && (stackMoveOption || splitMoveOption);

  // Status banner text
  const mySeatObj = mySeatColor !== null ? seats[mySeatColor] : null;
  const myRankIdx =
    phase === "playing" && mySeatColor !== null ? rankings.indexOf(mySeatColor) : -1;
  const isMySeatFinished = myRankIdx >= 0;
  const activeIsAuto = Boolean(activeSeat?.mode === "human" && activeSeat?.autoPlay);
  let statusTitle = "等待开局";
  let statusSub = "请在上方选择座位并准备";
  if (phase === "playing") {
    if (isMySeatFinished) {
      statusTitle = `你已完赛 · 第 ${myRankIdx + 1} 名`;
      statusSub = activeMeta
        ? `观战中 · 当前轮到 ${activeMeta.name}`
        : "正在等待其余玩家决出名次...";
    } else if (isAutoPlay && activeColorIdx === mySeatColor) {
      statusTitle = `托管中 (${themeMeta.name})`;
      statusSub = isAnimating
        ? "AI 正在结算飞行与特殊效果..."
        : subPhase === "awaiting_roll"
          ? "AI 正在自动掷骰..."
          : "AI 正在自动选择走法...";
    } else if (isAutoPlay) {
      statusTitle = activeMeta ? `托管中 · 等待 ${activeMeta.name}` : "托管运行中";
      statusSub = "轮到你时 AI 将自动代打，可随时取消";
    } else if (isAnimating) {
      statusTitle = activeMeta ? `${activeMeta.name} 行动演示中` : "动画演示中";
      statusSub = "正在结算飞行与特殊效果...";
    } else if (isMyTurnToRoll) {
      statusTitle = `轮到你了 (${themeMeta.name})`;
      statusSub = "点击掷骰子或按空格键";
    } else if (isMyTurnToMove) {
      statusTitle = `掷出 ${lastRoll ?? "-"} 点 · 请走子`;
      statusSub =
        legalMoves.length === 1
          ? "仅有 1 个合法走法，点击飞机或下方按钮"
          : `共 ${legalMoves.length} 个合法走法可选`;
    } else if (mySeatColor === null) {
      statusTitle = "旁观模式";
      statusSub = activeMeta
        ? `当前轮到 ${activeMeta.name} (${
            activeSeat?.mode === "ai"
              ? "AI"
              : activeIsAuto
                ? `${activeSeat?.ownerName || "玩家"} · 托管中`
                : activeSeat?.ownerName || "玩家"
          })`
        : "等待回合开始";
    } else {
      statusTitle = activeMeta ? `等待 ${activeMeta.name} 行动` : "等待对手";
      statusSub =
        subPhase === "awaiting_roll"
          ? `${activeSeat?.mode === "ai" ? "AI 电脑" : activeIsAuto ? "托管中 · AI" : activeSeat?.ownerName || "对手"} 正在掷骰...`
          : `${activeSeat?.mode === "ai" ? "AI 电脑" : activeIsAuto ? "托管中 · AI" : activeSeat?.ownerName || "对手"} 正在思考走法...`;
    }
  } else if (phase === "finished") {
    statusTitle = "本局已结束";
    statusSub = "可点击右上角重开一局";
  }

  return (
    <section
      className={[
        "panel control-dock",
        isMyTurn ? "dock-my-turn" : "dock-waiting",
        mySeatColor === null && phase === "playing" ? "dock-spectator" : ""
      ]
        .filter(Boolean)
        .join(" ")}
      style={
        {
          "--player-accent": themeMeta.fill,
          "--player-soft": themeMeta.soft,
          "--player-stroke": themeMeta.stroke,
          "--player-dark": themeMeta.dark
        } as React.CSSProperties
      }
      aria-label="行动控制台"
    >
      {/* Accent Header */}
      <div className="dock-header">
        <div className="dock-turn-badge">
          {mySeatColor === null && phase === "playing" ? (
            <Eye size={16} />
          ) : isAutoPlay && phase === "playing" ? (
            <Bot size={16} />
          ) : isMyTurn ? (
            <Sparkles size={16} />
          ) : (
            <Clock size={16} />
          )}
          <div className="dock-turn-text">
            <strong>{statusTitle}</strong>
            <span>{statusSub}</span>
          </div>
        </div>

        <div className="dock-header-right">
          {phase === "playing" && consecutiveSixes > 0 && (
            <div
              className={`six-streak-badge ${
                rules.threeSixesPenalty !== "none" && consecutiveSixes >= 2
                  ? "is-danger"
                  : ""
              }`}
              title="连续掷出 6 的次数"
            >
              连 6：{consecutiveSixes}
              {rules.threeSixesPenalty !== "none" ? "/3" : ""}
            </div>
          )}

          {phase === "playing" && mySeatColor !== null && !isMySeatFinished && (
            <button
              type="button"
              className={`btn-autoplay-toggle ${isAutoPlay ? "is-on" : ""}`}
              onClick={() => onToggleAutoPlay(!isAutoPlay)}
              disabled={!connected}
              title={isAutoPlay ? "取消托管，恢复手操" : "交给 AI 自动代打"}
            >
              <Bot size={13} />
              <span>{isAutoPlay ? "取消托管" : "托管"}</span>
            </button>
          )}
        </div>
      </div>

      {/* Dice & Roll CTA */}
      <div className="dock-dice-area">
        <div className="dice-stage">
          <DiceFace value={shownDiceValue} rolling={isRolling} />
          <div className="dice-readout">
            <span className="dice-readout-label">
              {isRolling ? "掷骰中" : lastRoll !== null ? "当前点数" : "准备掷骰"}
            </span>
            <span className="dice-readout-val">
              {shownDiceValue !== null ? shownDiceValue : "—"}
            </span>
            {phase === "playing" && activeMeta && (
              <span className="dice-owner-tag">
                <i style={{ background: activeMeta.fill }} />
                {activeMeta.name}
              </span>
            )}
          </div>
        </div>

        {phase === "playing" && mySeatColor !== null ? (
          isMySeatFinished ? (
            <div className="finished-dock-pill">
              <Trophy size={15} />
              <span>已锁定第 {myRankIdx + 1} 名 · 观战中</span>
            </div>
          ) : isAutoPlay ? (
            <button
              type="button"
              className="btn-roll is-autoplay-active"
              onClick={() => onToggleAutoPlay(false)}
              disabled={!connected}
            >
              <Bot size={20} />
              <span>取消托管 · 恢复手操</span>
            </button>
          ) : (
            <button
              type="button"
              className={`btn-roll ${isMyTurnToRoll ? "is-ready-pulse" : ""}`}
              onClick={onRollDice}
              disabled={!connected || !isMyTurnToRoll || isAnimating}
            >
              <Dices size={20} />
              <span>{isMyTurnToRoll ? "掷骰子" : isMyTurnToMove ? "请先走子" : "等待回合"}</span>
              {isMyTurnToRoll && <kbd className="keycap">空格</kbd>}
            </button>
          )
        ) : phase === "playing" ? (
          <div className="spectator-pill">
            <Eye size={15} />
            <span>观战中 · 等待空位或重开</span>
          </div>
        ) : (
          <div className="setup-dock-pill">
            <span>开局后在此掷骰与选子</span>
          </div>
        )}
      </div>

      {/* 4 Plane Status Indicators */}
      <div className="dock-planes">
        <div className="dock-section-label">
          <span>
            {mySeatColor !== null ? `我方机队 (${themeMeta.name})` : `${themeMeta.name}机队`}
          </span>
          <span className="plane-goal-count">
            目标 {myPieces.filter((p) => p.state === "goal").length}/{rules.piecesToWin}
          </span>
        </div>
        <div className="plane-grid">
          {myPieces.map((piece) => {
            const st = getPieceStatusLabel(piece);
            const matchingMoves = isMyTurnToMove
              ? legalMoves.filter((m) => m.pieceIds.includes(piece.id))
              : [];
            const canClick = matchingMoves.length > 0;
            const isHovered =
              hoveredMoveId !== null &&
              matchingMoves.some((m) => m.moveId === hoveredMoveId);

            return (
              <button
                key={piece.id}
                type="button"
                className={`plane-chip ${st.badgeClass} ${canClick ? "is-clickable" : ""} ${isHovered ? "is-hovered" : ""}`}
                disabled={!canClick}
                onMouseEnter={() => {
                  if (matchingMoves[0]) onHoverMove(matchingMoves[0].moveId);
                }}
                onMouseLeave={() => onHoverMove(null)}
                onClick={() => {
                  if (matchingMoves.length === 1) {
                    onChooseMove(matchingMoves[0].moveId);
                  } else if (matchingMoves.length > 1) {
                    onSelectStackNode(matchingMoves[0].fromNodeId);
                    onHoverMove(matchingMoves[0].moveId);
                  }
                }}
              >
                <span className="plane-chip-head">
                  <kbd className="plane-keycap">{piece.pieceIndex + 1}</kbd>
                  <Plane size={12} />
                </span>
                <span className="plane-chip-state">{st.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Per-player own autopilot AI tuning strip */}
      {phase === "playing" && mySeatObj && !isMySeatFinished && (
        <div className="dock-autopilot-config" aria-label="我的托管 AI 设置">
          <span className="dac-label">
            <Bot size={12} />
            托管 AI
          </span>
          <select
            className="seat-ai-select"
            value={mySeatObj.aiStrength ?? 100}
            disabled={!connected}
            onChange={(e) =>
              onSetSeatAiConfig(mySeatObj.colorIdx, {
                aiStrength: Number(e.target.value)
              })
            }
            aria-label="我的托管 AI 强度"
          >
            <option value={100}>大师 100%</option>
            <option value={75}>大师 75%</option>
            <option value={50}>大师 50%</option>
            <option value={25}>大师 25%</option>
          </select>
          <select
            className="seat-ai-select"
            value={mySeatObj.aiStyle ?? "balanced"}
            disabled={!connected}
            onChange={(e) =>
              onSetSeatAiConfig(mySeatObj.colorIdx, {
                aiStyle: e.target.value as AiStyle
              })
            }
            aria-label="我的托管 AI 风格"
          >
            <option value="balanced">均衡</option>
            <option value="aggressive">进攻</option>
            <option value="defensive">稳健</option>
          </select>
        </div>
      )}

      {/* Compact 1-row scoreboard (replaces hidden SeatBar during live play) */}
      {phase === "playing" && (
        <div className="mini-scoreboard" aria-label="各方进度">
          {seats
            .filter((s) => s.mode !== "empty")
            .map((seat) => {
              const meta = COLOR_METAS[seat.colorIdx];
              const done = pieces.filter(
                (p) => p.colorIdx === seat.colorIdx && p.state === "goal"
              ).length;
              const isTurn = activeColorIdx === seat.colorIdx;
              const rankIdx = rankings.indexOf(seat.colorIdx);
              return (
                <div
                  key={seat.colorIdx}
                  className={`mini-score-pill ${isTurn ? "is-turn" : ""}`}
                  style={
                    {
                      "--ms-fill": meta.fill,
                      "--ms-soft": meta.soft,
                      "--ms-dark": meta.dark
                    } as React.CSSProperties
                  }
                  title={`${meta.name}${seat.mode === "ai" ? " (AI)" : seat.autoPlay ? " (托管)" : seat.ownerName ? ` (${seat.ownerName})` : ""}`}
                >
                  <i style={{ background: meta.fill }} />
                  <span className="ms-name">{meta.shortName}</span>
                  <strong>
                    {done}/{rules.piecesToWin}
                  </strong>
                  {rankIdx >= 0 ? (
                    <em className="ms-tag">#{rankIdx + 1}</em>
                  ) : seat.mode === "ai" ? (
                    <em className="ms-tag">AI</em>
                  ) : seat.autoPlay ? (
                    <em className="ms-tag">托</em>
                  ) : null}
                </div>
              );
            })}
        </div>
      )}

      {/* Stack Split Chooser */}
      {showStackChooser && (
        <div className="stack-chooser" role="dialog" aria-label="选择叠子走法">
          <div className="stack-chooser-head">
            <span>
              <Layers size={14} />
              叠子移动方式
            </span>
            <button
              type="button"
              className="icon-btn-sm"
              onClick={onClearStackSelection}
              title="取消选择"
            >
              <X size={14} />
            </button>
          </div>
          <div className="stack-chooser-buttons">
            {stackMoveOption && (
              <button
                type="button"
                className="btn-stack-choice btn-stack-whole"
                onMouseEnter={() => onHoverMove(stackMoveOption.moveId)}
                onMouseLeave={() => onHoverMove(null)}
                onClick={() => onChooseMove(stackMoveOption.moveId)}
              >
                <Layers size={15} />
                <div>
                  <strong>
                    整叠走 (×{stackMoveOption.pieceIds.length}) <kbd className="inline-key">Enter</kbd>
                  </strong>
                  <span>{stackMoveOption.label}</span>
                </div>
              </button>
            )}
            {splitMoveOption && (
              <button
                type="button"
                className="btn-stack-choice btn-stack-split"
                onMouseEnter={() => onHoverMove(splitMoveOption.moveId)}
                onMouseLeave={() => onHoverMove(null)}
                onClick={() => onChooseMove(splitMoveOption.moveId)}
              >
                <Split size={15} />
                <div>
                  <strong>
                    只走 1 架 <kbd className="inline-key">S</kbd>
                  </strong>
                  <span>{splitMoveOption.label}</span>
                </div>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Legal Moves List */}
      {isMyTurnToMove && legalMoves.length > 0 && (() => {
        const displayedMoves = legalMoves.filter((mv, idx) => {
          if (mv.kind !== "takeoff") return true;
          return legalMoves.findIndex((m) => m.kind === "takeoff") === idx;
        });
        return (
        <div className="dock-moves">
          <div className="dock-section-label">
            <span>可选走法 ({displayedMoves.length})</span>
            <span className="muted-tiny">点击任意发光飞机可直接操纵</span>
          </div>
          <div className="move-list">
            {displayedMoves.map((mv) => {
              const isSelectedNode =
                selectedStackNodeId !== null && mv.fromNodeId === selectedStackNodeId;
              return (
                <button
                  key={mv.moveId}
                  type="button"
                  className={[
                    "move-item",
                    hoveredMoveId === mv.moveId ? "is-hovered" : "",
                    isSelectedNode ? "is-selected" : ""
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  onMouseEnter={() => onHoverMove(mv.moveId)}
                  onMouseLeave={() => onHoverMove(null)}
                  onClick={() => onChooseMove(mv.moveId)}
                >
                  <span className="move-item-label">
                    {mv.kind === "takeoff" ? "任意机库飞机起飞" : mv.label}
                  </span>
                  <span className="move-tags">
                    {mv.kind === "takeoff" && <em className="mtag mtag-takeoff">起飞</em>}
                    {mv.kind === "move_stack" && (
                      <em className="mtag mtag-stack">×{mv.pieceIds.length}</em>
                    )}
                    {mv.kind === "split_stack" && <em className="mtag mtag-split">拆分</em>}
                    {mv.willJump && (
                      <em className="mtag mtag-jump">
                        <Zap size={10} />跳
                      </em>
                    )}
                    {mv.willFly && <em className="mtag mtag-fly">飞</em>}
                    {mv.willCapture && (
                      <em className="mtag mtag-cap">
                        <Crosshair size={10} />撞
                      </em>
                    )}
                    {mv.willHitTornado && (
                      <em className="mtag mtag-tornado">
                        <Wind size={10} />风
                      </em>
                    )}
                    {mv.willBounce && (
                      <em className="mtag mtag-bounce">
                        <RotateCcw size={10} />弹
                      </em>
                    )}
                    {mv.willGoal && (
                      <em className="mtag mtag-goal">
                        <Trophy size={10} />终
                      </em>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
        );
      })()}

      {/* Opponent waiting footer when playing and not my turn */}
      {phase === "playing" && !isMyTurn && activeMeta && (
        <div className="opponent-wait-card">
          <span
            className="opp-dot-pulse"
            style={{ background: activeMeta.fill }}
          />
          <div className="opp-wait-info">
            <strong>{activeMeta.name}</strong>
            <span>
              {activeSeat?.mode === "ai"
                ? "AI 电脑"
                : activeIsAuto
                  ? `${activeSeat?.ownerName || "玩家"} · 托管中`
                  : activeSeat?.ownerName || "玩家"}{" "}
              ·{" "}
              {isAnimating
                ? "播放动作中"
                : subPhase === "awaiting_roll"
                  ? "等待掷骰子"
                  : `掷出 ${lastRoll ?? "-"}，选择走法中`}
            </span>
          </div>
        </div>
      )}

      {/* Compact Desktop Keyboard Shortcut Bar */}
      <div className="kbd-shortcut-bar" aria-label="快捷键提示">
        <span><kbd>Space</kbd> 掷骰</span>
        <span><kbd>1-4</kbd> 选飞机</span>
        <span><kbd>S</kbd> 拆叠机</span>
        <span><kbd>R</kbd> 旋转90°</span>
        <span><kbd>F</kbd> 全屏</span>
      </div>
    </section>
  );
};
