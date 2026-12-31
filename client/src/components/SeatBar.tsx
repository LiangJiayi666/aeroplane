import React from "react";
import {
  User,
  Bot,
  CircleDashed,
  Check,
  X,
  LogOut,
  Play,
  WifiOff,
  UserPlus,
  ShieldAlert
} from "lucide-react";
import { COLOR_METAS } from "@shared/board";
import type { AiStyle, ColorIdx, Piece, SeatMode, SeatState, TablePhase } from "@shared/types";

interface SeatBarProps {
  phase: TablePhase;
  seats: SeatState[];
  pieces: Piece[];
  piecesToWin: number;
  rankings: ColorIdx[];
  activeColorIdx: ColorIdx | null;
  playerToken: string;
  connected: boolean;
  onClaimSeat: (colorIdx: ColorIdx) => void;
  onReleaseSeat: (colorIdx: ColorIdx) => void;
  onSetSeatMode: (colorIdx: ColorIdx, mode: SeatMode) => void;
  onTakeoverSeat: (colorIdx: ColorIdx) => void;
  onSetAutoPlay: (colorIdx: ColorIdx, autoPlay: boolean) => void;
  onSetSeatAiConfig: (colorIdx: ColorIdx, config: { aiStrength?: number; aiStyle?: AiStyle }) => void;
  onSetReady: (ready: boolean) => void;
  onStartGame: () => void;
}

const MODE_OPTIONS: Array<{ value: SeatMode; label: string; icon: React.ReactNode }> = [
  { value: "human", label: "人类", icon: <User size={12} /> },
  { value: "ai", label: "AI", icon: <Bot size={12} /> },
  { value: "empty", label: "空位", icon: <CircleDashed size={12} /> }
];

export const SeatBar: React.FC<SeatBarProps> = ({
  phase,
  seats,
  pieces,
  piecesToWin,
  rankings,
  activeColorIdx,
  playerToken,
  connected,
  onClaimSeat,
  onReleaseSeat,
  onSetSeatMode,
  onTakeoverSeat,
  onSetAutoPlay,
  onSetSeatAiConfig,
  onSetReady,
  onStartGame
}) => {
  const isSetup = phase === "setup";

  const activeSeats = seats.filter((s) => s.mode !== "empty");
  const humanSeats = seats.filter((s) => s.mode === "human");
  const claimedHumans = humanSeats.filter((s) => s.ownerToken !== null);
  const allClaimedHumansReady =
    claimedHumans.length === 0 || claimedHumans.every((s) => s.ready);
  const hasUnclaimedHuman = humanSeats.some((s) => s.ownerToken === null);
  const hasOfflineHuman = claimedHumans.some((s) => !s.connected);
  const canStart =
    connected &&
    isSetup &&
    activeSeats.length >= 2 &&
    !hasUnclaimedHuman &&
    !hasOfflineHuman &&
    allClaimedHumansReady;

  let startHint = "";
  if (activeSeats.length < 2) {
    startHint = "至少需要 2 个座位启用";
  } else if (hasUnclaimedHuman) {
    startHint = "仍有空置的人类座位未入座";
  } else if (hasOfflineHuman) {
    startHint = "有已入座玩家不在线";
  } else if (!allClaimedHumansReady) {
    startHint = "等待已入座玩家点击准备";
  }

  // Order seats so Red (0) & Blue (2) stand out as primary side-by-side, followed by Yellow (1) & Green (3)
  const orderedSeats = isSetup
    ? [seats[0], seats[2], seats[1], seats[3]].filter(Boolean)
    : seats;

  return (
    <section
      className={`seat-bar ${isSetup ? "seat-bar-setup" : "seat-bar-compact"}`}
      aria-label="座位与开局"
    >
      <div className="seat-grid">
        {orderedSeats.map((seat) => {
          const meta = COLOR_METAS[seat.colorIdx];
          const isPrimary = seat.colorIdx === 0 || seat.colorIdx === 2;
          const isMine = seat.mode === "human" && seat.ownerToken === playerToken;
          const isTurn = !isSetup && activeColorIdx === seat.colorIdx;
          const isOffline =
            seat.mode === "human" && seat.ownerToken !== null && !seat.connected;
          const isOccupiedByOtherOnline =
            seat.mode === "human" && seat.ownerToken !== null && !isMine && seat.connected;
          const finishedCount = pieces.filter(
            (p) => p.colorIdx === seat.colorIdx && p.state === "goal"
          ).length;
          const rankIdx = !isSetup ? rankings.indexOf(seat.colorIdx) : -1;

          return (
            <div
              key={seat.colorIdx}
              className={[
                "seat-card",
                isPrimary && isSetup ? "seat-primary" : "",
                isMine ? "seat-mine" : "",
                isTurn ? "seat-active-turn" : "",
                seat.mode === "empty" ? "seat-empty" : "",
                isOffline ? "seat-offline" : ""
              ]
                .filter(Boolean)
                .join(" ")}
              style={
                {
                  "--seat-fill": meta.fill,
                  "--seat-soft": meta.soft,
                  "--seat-dark": meta.dark,
                  "--seat-stroke": meta.stroke
                } as React.CSSProperties
              }
            >
              <div className="seat-card-top">
                <div className="seat-identity">
                  <span className="seat-dot" />
                  <span className="seat-name">{meta.name}</span>
                  {isSetup && isPrimary && (
                    <span className="seat-tag tag-primary">主力</span>
                  )}
                  {isMine && <span className="seat-tag tag-me">我</span>}
                  {isSetup && isMine && (
                    <span className={`seat-tag ${seat.ready ? "tag-ready" : "tag-unready"}`}>
                      {seat.ready ? "已准备" : "未准备"}
                    </span>
                  )}
                  {rankIdx >= 0 && (
                    <span className="seat-tag tag-rank">第 {rankIdx + 1} 名</span>
                  )}
                  {seat.mode === "human" && seat.autoPlay && (
                    <span className="seat-tag tag-autoplay">托管中</span>
                  )}
                  {isTurn && <span className="seat-tag tag-turn">行动中</span>}
                </div>

                {isSetup ? (
                  <div className="seat-mode-pills" role="group" aria-label={`${meta.name}模式`}>
                    {MODE_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        className={`mode-pill ${seat.mode === opt.value ? "active" : ""}`}
                        onClick={() => onSetSeatMode(seat.colorIdx, opt.value)}
                        title={
                          isOccupiedByOtherOnline
                            ? `${meta.name}已被 ${seat.ownerName} 占座`
                            : `切换${meta.name}为${opt.label}`
                        }
                        disabled={!connected || isOccupiedByOtherOnline}
                      >
                        {opt.icon}
                        <span>{opt.label}</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="seat-score-pill" title="已到达终点架数">
                    {seat.mode === "empty" ? (
                      "未参战"
                    ) : (
                      <>
                        <span>{finishedCount}</span>/{piecesToWin}
                      </>
                    )}
                  </div>
                )}
              </div>

              <div className="seat-card-bottom">
                {seat.mode === "empty" && (
                  <div className="seat-status-row">
                    <span className="seat-subtext">已留空</span>
                    {isSetup && (
                      <button
                        type="button"
                        className="btn-xs btn-ghost"
                        onClick={() => onClaimSeat(seat.colorIdx)}
                        disabled={!connected}
                      >
                        <UserPlus size={12} />
                        设为我方
                      </button>
                    )}
                  </div>
                )}

                {seat.mode === "ai" && (
                  <>
                    <div className="seat-status-row">
                      <span className="seat-subtext ai-label">
                        <Bot size={13} />
                        大师 AI · 自动准备
                      </span>
                      {isSetup && (
                        <span className="ready-pill is-ready">
                          <Check size={11} />
                          就绪
                        </span>
                      )}
                    </div>
                    {isSetup && (
                      <div className="seat-ai-config">
                        <span className="seat-ai-label">强度</span>
                        <select
                          className="seat-ai-select"
                          value={seat.aiStrength ?? 100}
                          disabled={!connected}
                          onChange={(e) =>
                            onSetSeatAiConfig(seat.colorIdx, {
                              aiStrength: Number(e.target.value)
                            })
                          }
                          aria-label={`${meta.name} AI 强度`}
                        >
                          <option value={100}>100% 满血</option>
                          <option value={75}>75% 高手</option>
                          <option value={50}>50% 普通</option>
                          <option value={25}>25% 放松</option>
                        </select>
                        <select
                          className="seat-ai-select"
                          value={seat.aiStyle ?? "balanced"}
                          disabled={!connected}
                          onChange={(e) =>
                            onSetSeatAiConfig(seat.colorIdx, {
                              aiStyle: e.target.value as AiStyle
                            })
                          }
                          aria-label={`${meta.name} AI 风格`}
                        >
                          <option value="balanced">均衡</option>
                          <option value="aggressive">进攻</option>
                          <option value="defensive">稳健</option>
                        </select>
                      </div>
                    )}
                  </>
                )}

                {seat.mode === "human" && seat.ownerToken === null && (
                  <div className="seat-status-row">
                    <span className="seat-subtext">等待玩家入座</span>
                    {isSetup && (
                      <button
                        type="button"
                        className="btn-xs btn-seat-claim"
                        onClick={() => onClaimSeat(seat.colorIdx)}
                        disabled={!connected}
                      >
                        <UserPlus size={12} />
                        入座
                      </button>
                    )}
                  </div>
                )}

                {seat.mode === "human" && seat.ownerToken !== null && (
                  <>
                  <div className="seat-status-row">
                    <div className="seat-owner-info">
                      {isOffline ? (
                        <WifiOff size={13} className="offline-icon" />
                      ) : (
                        <User size={13} />
                      )}
                      <span className="seat-owner-name">
                        {seat.ownerName || "玩家"}
                      </span>
                      {isOffline && (
                        <span className="seat-tag tag-offline">掉线</span>
                      )}
                    </div>

                    <div className="seat-actions">
                      {isSetup && isMine && (
                        <>
                          <button
                            type="button"
                            className={`btn-xs ${seat.ready ? "btn-ready-cancel" : "btn-ready-go"}`}
                            onClick={() => onSetReady(!seat.ready)}
                            disabled={!connected}
                            title={seat.ready ? "取消准备状态 (Enter)" : "确认准备开局 (Enter)"}
                          >
                            {seat.ready ? <X size={12} /> : <Check size={12} />}
                            {seat.ready ? "取消准备" : "点击准备"}
                            <kbd className={`btn-kbd ${seat.ready ? "" : "on-primary"}`}>Enter</kbd>
                          </button>
                          <button
                            type="button"
                            className="btn-xs btn-ghost"
                            onClick={() => onReleaseSeat(seat.colorIdx)}
                            title="退出此座位（保留为人类空席）"
                            disabled={!connected}
                          >
                            <LogOut size={12} />
                          </button>
                        </>
                      )}

                      {isSetup && !isMine && (
                        <>
                          <span className={`ready-pill ${seat.ready ? "is-ready" : ""}`}>
                            {seat.ready ? (
                              <>
                                <Check size={11} />
                                已准备
                              </>
                            ) : (
                              "未准备"
                            )}
                          </span>
                          {isOffline && (
                            <button
                              type="button"
                              className="btn-xs btn-warn"
                              onClick={() => onTakeoverSeat(seat.colorIdx)}
                              disabled={!connected}
                            >
                              <ShieldAlert size={12} />
                              接管
                            </button>
                          )}
                        </>
                      )}

                      {phase === "playing" && isMine && rankIdx === -1 && (
                        <button
                          type="button"
                          className={`btn-xs ${seat.autoPlay ? "btn-autoplay-seat-on" : "btn-autoplay-seat-off"}`}
                          onClick={() => onSetAutoPlay(seat.colorIdx, !seat.autoPlay)}
                          disabled={!connected}
                          title={seat.autoPlay ? "取消托管，恢复手动操作" : "开启 AI 托管"}
                        >
                          <Bot size={12} />
                          {seat.autoPlay ? "取消托管" : "托管"}
                        </button>
                      )}

                      {!isSetup && isOffline && !isMine && (
                        <button
                          type="button"
                          className="btn-xs btn-warn"
                          onClick={() => onTakeoverSeat(seat.colorIdx)}
                          disabled={!connected}
                        >
                          <ShieldAlert size={12} />
                          接管
                        </button>
                      )}
                    </div>
                  </div>
                  {isSetup && isMine && (
                    <div className="seat-ai-config">
                      <span className="seat-ai-label">
                        <Bot size={11} />
                        托管 AI
                      </span>
                      <select
                        className="seat-ai-select"
                        value={seat.aiStrength ?? 100}
                        disabled={!connected}
                        onChange={(e) =>
                          onSetSeatAiConfig(seat.colorIdx, {
                            aiStrength: Number(e.target.value)
                          })
                        }
                        aria-label={`${meta.name} 托管 AI 强度`}
                      >
                        <option value={100}>100% 满血</option>
                        <option value={75}>75% 高手</option>
                        <option value={50}>50% 普通</option>
                        <option value={25}>25% 放松</option>
                      </select>
                      <select
                        className="seat-ai-select"
                        value={seat.aiStyle ?? "balanced"}
                        disabled={!connected}
                        onChange={(e) =>
                          onSetSeatAiConfig(seat.colorIdx, {
                            aiStyle: e.target.value as AiStyle
                          })
                        }
                        aria-label={`${meta.name} 托管 AI 风格`}
                      >
                        <option value="balanced">均衡</option>
                        <option value="aggressive">进攻</option>
                        <option value="defensive">稳健</option>
                      </select>
                    </div>
                  )}
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {isSetup && (
        <div className="seat-start-bar">
          <div className="seat-start-hint">
            <span>
              已启用 <strong>{activeSeats.length}</strong> 个座位
            </span>
            {startHint && <span className="hint-warn"> · {startHint}</span>}
          </div>
          {humanSeats.length === 0 && (
            <div className="seat-start-actions">
              <button
                type="button"
                className="btn btn-sm btn-primary btn-start-game"
                onClick={onStartGame}
                disabled={!canStart}
                title="按 Enter 开始纯 AI 对局"
              >
                <Play size={15} />
                开始对局
                <kbd className="btn-kbd on-primary">Enter</kbd>
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
