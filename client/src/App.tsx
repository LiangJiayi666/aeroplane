import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Users,
  Compass,
  Volume2,
  VolumeX,
  SlidersHorizontal,
  RotateCcw,
  Trophy,
  X,
  Check,
  Edit3,
  AlertTriangle,
  Sparkles,
  Wifi,
  WifiOff,
  Plane,
  Maximize2,
  Minimize2,
  BookOpen
} from "lucide-react";
import { COLOR_METAS } from "@shared/board";
import type { ColorIdx } from "@shared/types";
import { soundEngine } from "./audio/soundEngine";
import { useGameSocket } from "./hooks/useGameSocket";
import { BoardSvg } from "./components/BoardSvg";
import { SeatBar } from "./components/SeatBar";
import { ControlDock } from "./components/ControlDock";
import { RulesDrawer } from "./components/RulesDrawer";
import { NotationDrawer } from "./components/NotationDrawer";
import { EventLog } from "./components/EventLog";

export default function App() {
  const {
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
  } = useGameSocket();

  // Audio controls state (initialized from soundEngine persisted settings)
  const [volume, setVolume] = useState<number>(() => soundEngine.getVolume());
  const [muted, setMuted] = useState<boolean>(() => soundEngine.isMuted());

  // UI view state
  const [rulesOpen, setRulesOpen] = useState(false);
  const [notationOpen, setNotationOpen] = useState(false);
  const [rotateOffset, setRotateOffset] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [hoveredMoveId, setHoveredMoveId] = useState<string | null>(null);
  const [selectedStackNodeId, setSelectedStackNodeId] = useState<string | null>(null);
  const [hideWinnerOverlay, setHideWinnerOverlay] = useState(false);

  // Nickname inline edit
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(playerName);
  const nameInputRef = useRef<HTMLInputElement | null>(null);

  // Rules notice toast visibility
  const [visibleNoticeTs, setVisibleNoticeTs] = useState<number | null>(null);

  // Sync fullscreen state
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  // Lock page viewport scrolling once a match has started or fullscreen is active
  useEffect(() => {
    const shouldLock = (state !== null && state.phase !== "setup") || isFullscreen;
    document.documentElement.classList.toggle("viewport-locked", shouldLock);
    return () => {
      document.documentElement.classList.remove("viewport-locked");
    };
  }, [state?.phase, isFullscreen]);

  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    } else {
      document.documentElement.requestFullscreen?.().catch(() => {});
    }
  };

  // Unlock Web Audio on first user interaction
  useEffect(() => {
    const unlock = () => {
      soundEngine.unlock();
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
    window.addEventListener("pointerdown", unlock, { passive: true });
    window.addEventListener("keydown", unlock, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);

  // Sync draft nickname
  useEffect(() => {
    if (!editingName) setDraftName(playerName);
  }, [playerName, editingName]);

  useEffect(() => {
    if (editingName) {
      nameInputRef.current?.focus();
      nameInputRef.current?.select();
    }
  }, [editingName]);

  // Show/auto-dismiss rules notice toast
  useEffect(() => {
    if (!rulesNotice) return;
    setVisibleNoticeTs(rulesNotice.timestamp);
    const timer = window.setTimeout(() => {
      setVisibleNoticeTs((cur) => (cur === rulesNotice.timestamp ? null : cur));
    }, 4200);
    return () => window.clearTimeout(timer);
  }, [rulesNotice]);

  // Auto-clear error toast after 5.5s
  useEffect(() => {
    if (!errorMsg) return;
    const timer = window.setTimeout(() => clearError(), 5500);
    return () => window.clearTimeout(timer);
  }, [errorMsg, clearError]);

  // Reset transient selections when phase/turn/roll changes
  useEffect(() => {
    setHoveredMoveId(null);
    setSelectedStackNodeId(null);
  }, [
    state?.phase,
    state?.subPhase,
    state?.activeColorIdx,
    state?.lastRoll,
    state?.legalMoves.length
  ]);

  // Reset winner overlay dismiss flag when a new game starts or finishes
  useEffect(() => {
    if (state?.phase !== "finished") {
      setHideWinnerOverlay(false);
    }
  }, [state?.phase]);

  // Determine my seat(s) & turn ownership
  const mySeats = useMemo(() => {
    if (!state) return [];
    return state.seats.filter(
      (s) => s.mode === "human" && s.ownerToken === playerToken
    );
  }, [state, playerToken]);

  const activeMySeat = useMemo(() => {
    if (!state || mySeats.length === 0) return null;
    if (state.activeColorIdx !== null) {
      const playingMine = mySeats.find((s) => s.colorIdx === state.activeColorIdx);
      if (playingMine) return playingMine;
    }
    return mySeats[0];
  }, [state, mySeats]);

  const mySeatColor: ColorIdx | null = activeMySeat ? activeMySeat.colorIdx : null;
  const viewColor: ColorIdx = mySeatColor ?? 0;
  const hasConnectedHumans = Boolean(
    state?.seats.some((s) => s.mode === "human" && s.ownerToken !== null && s.connected)
  );
  const canControlRestart = mySeats.length > 0 || !hasConnectedHumans;

  const activeSeatObj =
    state && state.activeColorIdx !== null
      ? state.seats[state.activeColorIdx]
      : null;
  const isMySeatAutoPlay = Boolean(activeMySeat?.autoPlay);

  const isMyTurnSeat =
    !!state &&
    state.phase === "playing" &&
    state.activeColorIdx !== null &&
    mySeats.some((s) => s.colorIdx === state.activeColorIdx);

  const isMyManualTurn = isMyTurnSeat && !activeSeatObj?.autoPlay;

  const isMyTurnToRoll =
    isMyManualTurn && !isAnimating && state?.subPhase === "awaiting_roll";
  const isMyTurnToMove =
    isMyManualTurn && !isAnimating && state?.subPhase === "awaiting_move";

  const rotateBoardCCW = () => {
    setRotateOffset((v) => (v + 270) % 360);
  };

  // Desktop keyboard controls (ignored when typing inside inputs/selects/textareas)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      if (!state) return;

      // Space: Roll dice
      if (e.code === "Space") {
        if (isMyTurnToRoll && connected) {
          e.preventDefault();
          soundEngine.unlock();
          actions.rollDice();
        }
        return;
      }

      const keyLower = e.key.toLowerCase();

      // Shift+R: Request restart (or accept pending restart invite); R: Rotate board 90° CCW
      if (keyLower === "r") {
        if (e.shiftKey) {
          if (
            connected &&
            state.phase !== "setup" &&
            !rulesOpen &&
            !notationOpen &&
            canControlRestart
          ) {
            e.preventDefault();
            if (state.restartRequest === null) {
              actions.requestRestart();
            } else if (state.restartRequest.fromToken !== playerToken) {
              actions.respondRestart(true);
            }
          }
          return;
        }
        e.preventDefault();
        rotateBoardCCW();
        return;
      }

      // Y / N: Respond to pending restart confirmation modal
      if (
        state.restartRequest !== null &&
        connected &&
        !rulesOpen &&
        !notationOpen &&
        canControlRestart
      ) {
        if (keyLower === "y" && state.restartRequest.fromToken !== playerToken) {
          e.preventDefault();
          actions.respondRestart(true);
          return;
        }
        if (keyLower === "n") {
          e.preventDefault();
          actions.respondRestart(false);
          return;
        }
      }

      // 1 / 2 / 3 / 4: Command player's own plane #1..#4
      if (
        (e.key === "1" || e.key === "2" || e.key === "3" || e.key === "4") &&
        isMyTurnToMove &&
        state.activeColorIdx !== null
      ) {
        const pieceIdx = Number(e.key) - 1;
        const myColorKey = COLOR_METAS[state.activeColorIdx].key;
        const targetPieceId = `${myColorKey}_${pieceIdx}`;
        const directMatches = state.legalMoves.filter((m) =>
          m.pieceIds.includes(targetPieceId)
        );
        if (directMatches.length === 0) return;

        const hasStackMove = directMatches.some(
          (m) => m.kind === "move_stack" || m.kind === "split_stack"
        );
        const matches = hasStackMove
          ? state.legalMoves.filter(
              (m) => m.fromNodeId === directMatches[0].fromNodeId
            )
          : directMatches;

        e.preventDefault();
        soundEngine.unlock();

        if (matches.length === 1) {
          setSelectedStackNodeId(null);
          setHoveredMoveId(null);
          actions.chooseMove(matches[0].moveId);
          return;
        }

        // Stack options (move_stack + split_stack)
        const fromNode = matches[0].fromNodeId;
        const stackMove =
          matches.find((m) => m.kind === "move_stack") ?? matches[0];
        if (selectedStackNodeId === fromNode) {
          setSelectedStackNodeId(null);
          setHoveredMoveId(null);
          actions.chooseMove(stackMove.moveId);
        } else {
          setSelectedStackNodeId(fromNode);
          setHoveredMoveId(stackMove.moveId);
        }
        return;
      }

      // Enter: Accept restart / toggle ready / rematch / confirm whole-stack move
      if (e.key === "Enter") {
        if (!rulesOpen && !notationOpen && connected) {
          if (state.restartRequest !== null) {
            if (canControlRestart && state.restartRequest.fromToken !== playerToken) {
              e.preventDefault();
              actions.respondRestart(true);
            }
            return;
          }
          if (state.phase === "setup") {
            e.preventDefault();
            if (activeMySeat) {
              actions.setReady(!activeMySeat.ready);
            } else {
              const hasHumanSeat = state.seats.some((s) => s.mode === "human");
              const aiCount = state.seats.filter((s) => s.mode === "ai").length;
              if (!hasHumanSeat && aiCount >= 2) {
                actions.startGame();
              }
            }
            return;
          }
          if (state.phase === "finished") {
            if (canControlRestart) {
              e.preventDefault();
              actions.requestRestart();
            }
            return;
          }
        }
        if (isMyTurnToMove && selectedStackNodeId) {
          const nodeMoves = state.legalMoves.filter(
            (m) => m.fromNodeId === selectedStackNodeId
          );
          const stackMove =
            nodeMoves.find((m) => m.kind === "move_stack") ?? nodeMoves[0];
          if (stackMove) {
            e.preventDefault();
            soundEngine.unlock();
            setSelectedStackNodeId(null);
            setHoveredMoveId(null);
            actions.chooseMove(stackMove.moveId);
          }
        }
        return;
      }

      // S: Split stack (move 1 plane) on selected stack node
      if (keyLower === "s" && isMyTurnToMove && selectedStackNodeId) {
        const splitMove = state.legalMoves.find(
          (m) =>
            m.fromNodeId === selectedStackNodeId && m.kind === "split_stack"
        );
        if (splitMove) {
          e.preventDefault();
          soundEngine.unlock();
          setSelectedStackNodeId(null);
          setHoveredMoveId(null);
          actions.chooseMove(splitMove.moveId);
        }
        return;
      }

      // Q: Toggle notation drawer
      if (keyLower === "q" && !e.shiftKey) {
        e.preventDefault();
        setNotationOpen((v) => {
          const next = !v;
          if (next) setRulesOpen(false);
          return next;
        });
        return;
      }

      // V: Dismiss winner modal to view final board
      if (
        keyLower === "v" &&
        !e.shiftKey &&
        state.phase === "finished" &&
        !isAnimating &&
        !hideWinnerOverlay &&
        !rulesOpen &&
        !notationOpen
      ) {
        e.preventDefault();
        setHideWinnerOverlay(true);
        return;
      }

      // G: Toggle rules drawer
      if (keyLower === "g" && !e.shiftKey) {
        e.preventDefault();
        setRulesOpen((v) => {
          const next = !v;
          if (next) setNotationOpen(false);
          return next;
        });
        return;
      }

      // F: Toggle fullscreen
      if (keyLower === "f") {
        e.preventDefault();
        toggleFullscreen();
        return;
      }

      // Escape: Close drawer / reject or cancel restart modal / clear transient selection
      if (e.key === "Escape") {
        if (rulesOpen) {
          setRulesOpen(false);
          return;
        }
        if (notationOpen) {
          setNotationOpen(false);
          return;
        }
        if (state.restartRequest !== null && connected && canControlRestart) {
          e.preventDefault();
          actions.respondRestart(false);
          return;
        }
        if (state.phase === "finished" && !isAnimating && !hideWinnerOverlay) {
          e.preventDefault();
          setHideWinnerOverlay(true);
          return;
        }
        setSelectedStackNodeId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    state,
    isMyTurnToRoll,
    isMyTurnToMove,
    selectedStackNodeId,
    connected,
    activeMySeat,
    canControlRestart,
    playerToken,
    rulesOpen,
    notationOpen,
    isAnimating,
    hideWinnerOverlay,
    actions
  ]);

  const handleVolumeChange = (next: number) => {
    const clamped = Math.max(0, Math.min(1, next));
    setVolume(clamped);
    soundEngine.setVolume(clamped);
    if (clamped > 0 && muted) {
      setMuted(false);
      soundEngine.setMuted(false);
    }
  };

  const handleToggleMute = () => {
    soundEngine.unlock();
    const next = !muted;
    setMuted(next);
    soundEngine.setMuted(next);
  };

  const commitName = () => {
    const trimmed = draftName.trim();
    if (trimmed && trimmed !== playerName) {
      setPlayerName(trimmed);
    } else {
      setDraftName(playerName);
    }
    setEditingName(false);
  };

  const handleBoardClick = (nodeId: string, pieceIds: string[]) => {
    if (!state || !isMyTurnToMove) return;

    // Match legal moves originating from clicked node (or involving clicked piece IDs)
    let matches = state.legalMoves.filter((m) => m.fromNodeId === nodeId);
    if (matches.length === 0 && pieceIds.length > 0) {
      matches = state.legalMoves.filter((m) =>
        m.pieceIds.some((pid) => pieceIds.includes(pid))
      );
    }

    if (matches.length === 0) {
      setSelectedStackNodeId(null);
      return;
    }

    if (matches.length === 1) {
      setSelectedStackNodeId(null);
      setHoveredMoveId(null);
      actions.chooseMove(matches[0].moveId);
      return;
    }

    const stackMove = matches.find((m) => m.kind === "move_stack");
    const splitMove = matches.find((m) => m.kind === "split_stack");

    if (stackMove && splitMove) {
      // First click selects & previews stack (allows split via S or dock);
      // second click right on the board executes the whole-stack move!
      const fromNode = stackMove.fromNodeId;
      if (selectedStackNodeId === fromNode) {
        setSelectedStackNodeId(null);
        setHoveredMoveId(null);
        actions.chooseMove(stackMove.moveId);
      } else {
        setSelectedStackNodeId(fromNode);
        setHoveredMoveId(stackMove.moveId);
      }
      return;
    }

    // Multiple independent single-piece moves on the same tile: move the exact clicked piece
    const exactMatch =
      pieceIds.length === 1
        ? matches.find((m) => m.pieceIds.includes(pieceIds[0]))
        : undefined;
    const chosen = exactMatch ?? matches[0];
    setSelectedStackNodeId(null);
    setHoveredMoveId(null);
    actions.chooseMove(chosen.moveId);
  };

  // Loading state before first table:state arrives
  if (!state) {
    return (
      <div className="app-shell app-loading">
        <div className="loading-card">
          <div className="loading-spinner">
            <Plane size={32} />
          </div>
          <h1>传统飞行棋 · 联机对战</h1>
          <p>{connected ? "正在同步桌面状态..." : "正在连接服务器..."}</p>
        </div>
      </div>
    );
  }

  const isSetup = state.phase === "setup";
  const isFinished = state.phase === "finished";
  const winnerMeta =
    state.winnerColor !== null ? COLOR_METAS[state.winnerColor] : null;
  const showRulesNotice =
    rulesNotice !== null && visibleNoticeTs === rulesNotice.timestamp;

  const restartReq = state.restartRequest;
  const isMyRestartRequest =
    restartReq !== null && restartReq.fromToken === playerToken;

  const activeTurnMeta =
    state.activeColorIdx !== null ? COLOR_METAS[state.activeColorIdx] : null;

  const offlineTakeoverSeats = !isSetup
    ? state.seats.filter(
        (s) =>
          s.mode === "human" &&
          s.ownerToken !== null &&
          !s.connected &&
          s.ownerToken !== playerToken
      )
    : [];

  const centerDice =
    fx.rollingDice !== null
      ? { colorIdx: fx.rollingDice.colorIdx, value: fx.rollingDice.value, rolling: true }
      : state.phase === "playing" && settledDice !== null
        ? { colorIdx: settledDice.colorIdx, value: settledDice.value, rolling: false }
        : state.phase === "playing" && state.lastRoll !== null && state.activeColorIdx !== null
          ? { colorIdx: state.activeColorIdx, value: state.lastRoll, rolling: false }
          : null;

  return (
    <div className={`app-shell ${!isSetup ? "is-playing" : ""} ${isFullscreen ? "is-fullscreen" : ""}`}>
      {/* Top Header */}
      <header className="top-header">
        <div className="brand-block">
          <div className="brand-logo" aria-hidden="true">
            <Plane size={18} />
          </div>
          <div className="brand-text">
            <h1>传统飞行棋</h1>
            <span className="brand-sub">
              {connected ? (
                <>
                  <Wifi size={11} />
                  {isSetup
                    ? "筹备中"
                    : isFinished
                      ? "已结束"
                      : `第 ${state.roundNumber} 回合`}
                </>
              ) : (
                <>
                  <WifiOff size={11} />
                  重连中...
                </>
              )}
              {state.activePresetName && (
                <>
                  {" · "}
                  <span className="preset-badge-inline">
                    {state.activePresetName}
                  </span>
                </>
              )}
            </span>
          </div>
        </div>

        <div className="header-controls">
          {/* Online count */}
          <span className="hdr-pill" title="当前在线人数">
            <Users size={14} />
            <strong>{state.onlineCount}</strong>
          </span>

          {/* Nickname inline edit */}
          <div className="hdr-nickname">
            {editingName ? (
              <form
                className="nickname-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  commitName();
                }}
              >
                <input
                  ref={nameInputRef}
                  type="text"
                  maxLength={16}
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  onBlur={commitName}
                />
                <button type="submit" className="icon-btn-sm" title="保存昵称">
                  <Check size={13} />
                </button>
              </form>
            ) : (
              <button
                type="button"
                className="hdr-pill hdr-btn"
                onClick={() => setEditingName(true)}
                title="点击修改昵称"
              >
                <span className="nick-text">{playerName}</span>
                <Edit3 size={12} />
              </button>
            )}
          </div>

          {/* Rotate board 90° counter-clockwise */}
          <button
            type="button"
            className="hdr-pill hdr-btn"
            onClick={rotateBoardCCW}
            title="逆时针旋转棋盘 90° (快捷键 R)"
          >
            <Compass size={14} />
            <span className="hide-xs">旋转视角</span>
            <kbd className="hdr-kbd hide-xs">R</kbd>
          </button>

          {/* Fullscreen toggle */}
          <button
            type="button"
            className={`hdr-pill hdr-btn ${isFullscreen ? "is-active" : ""}`}
            onClick={toggleFullscreen}
            title="切换全屏 (快捷键 F)"
          >
            {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            <span className="hide-xs">{isFullscreen ? "退出全屏" : "全屏"}</span>
            <kbd className="hdr-kbd hide-xs">F</kbd>
          </button>

          {/* Audio controls */}
          <div className="hdr-audio">
            <button
              type="button"
              className="hdr-pill hdr-btn icon-only"
              onClick={handleToggleMute}
              title={muted ? "取消静音" : "静音"}
              aria-label={muted ? "取消静音" : "静音"}
            >
              {muted || volume === 0 ? (
                <VolumeX size={15} />
              ) : (
                <Volume2 size={15} />
              )}
            </button>
            <input
              type="range"
              className="volume-slider hide-sm"
              min={0}
              max={1}
              step={0.05}
              value={muted ? 0 : volume}
              onChange={(e) => handleVolumeChange(Number(e.target.value))}
              aria-label="音量"
              title={`音量 ${Math.round((muted ? 0 : volume) * 100)}%`}
            />
          </div>

          {/* Notation drawer toggle */}
          <button
            type="button"
            className={`hdr-pill hdr-btn ${notationOpen ? "is-active" : ""}`}
            onClick={() => {
              setNotationOpen((v) => {
                const next = !v;
                if (next) setRulesOpen(false);
                return next;
              });
            }}
            title="查看与下载对局棋谱 (快捷键 Q)"
          >
            <BookOpen size={14} />
            <span>棋谱</span>
            {state.notation.length > 0 ? (
              <strong className="hdr-count-badge">{state.notation.length}</strong>
            ) : state.matchHistory.length > 0 ? (
              <strong className="hdr-count-badge">{state.matchHistory.length}局</strong>
            ) : null}
            <kbd className="hdr-kbd hide-xs">Q</kbd>
          </button>

          {/* Rules drawer toggle */}
          <button
            type="button"
            className={`hdr-pill hdr-btn ${rulesOpen ? "is-active" : ""}`}
            onClick={() => {
              setRulesOpen((v) => {
                const next = !v;
                if (next) setNotationOpen(false);
                return next;
              });
            }}
            title="打开规则设置 (快捷键 G)"
          >
            <SlidersHorizontal size={14} />
            <span>规则</span>
            {state.rules.tornado.enabled && (
              <span className="mini-dot-tornado" title="已启用龙卷风" />
            )}
            <kbd className="hdr-kbd hide-xs">G</kbd>
          </button>

          {/* Restart button (only for seated players or AI-only tables) */}
          {!isSetup && canControlRestart && (
            <button
              type="button"
              className="hdr-pill hdr-btn hdr-restart"
              onClick={actions.requestRestart}
              disabled={!connected || restartReq !== null}
              title="申请重新开局 (Shift+R)"
            >
              <RotateCcw size={14} />
              <span className="hide-xs">重开</span>
              <kbd className="hdr-kbd hide-xs">Shift+R</kbd>
            </button>
          )}
        </div>
      </header>

      {/* Main Content */}
      <main className={`main-workspace ${isSetup ? "is-setup-lobby" : ""}`}>
        {/* SeatBar only shown during setup; hidden once match starts */}
        {isSetup && (
          <SeatBar
            phase={state.phase}
            seats={state.seats}
            pieces={state.pieces}
            piecesToWin={state.rules.piecesToWin}
            rankings={state.rankings}
            activeColorIdx={state.activeColorIdx}
            playerToken={playerToken}
            connected={connected}
            onClaimSeat={actions.claimSeat}
            onReleaseSeat={actions.releaseSeat}
            onSetSeatMode={actions.setSeatMode}
            onTakeoverSeat={actions.takeoverSeat}
            onSetAutoPlay={(colorIdx, autoPlay) => actions.setAutoPlay(autoPlay, colorIdx)}
            onSetSeatAiConfig={actions.setSeatAiConfig}
            onSetReady={actions.setReady}
            onStartGame={actions.startGame}
          />
        )}

        {/* Disconnected seat takeover bar (takes 0px when all players are online) */}
        {offlineTakeoverSeats.length > 0 && (
          <div className="restart-banner offline-takeover-bar" role="alert">
            <div className="restart-banner-text">
              <WifiOff size={15} />
              <span>有玩家掉线，可接管其座位继续对局</span>
            </div>
            <div className="restart-banner-actions">
              {offlineTakeoverSeats.map((seat) => (
                <button
                  key={seat.colorIdx}
                  type="button"
                  className="btn-xs btn-warn"
                  disabled={!connected}
                  onClick={() => actions.takeoverSeat(seat.colorIdx)}
                >
                  接管 {COLOR_METAS[seat.colorIdx].name}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Board + Right Control Rail (hidden during setup lobby) */}
        {!isSetup && (
        <div className="table-layout">
          {/* Board Stage */}
          <section className="board-stage" aria-label="飞行棋棋盘">
            <div
              className={[
                "board-felt-frame",
                isMyManualTurn ? "frame-my-turn" : ""
              ]
                .filter(Boolean)
                .join(" ")}
              style={
                activeTurnMeta
                  ? ({ "--turn-accent": activeTurnMeta.fill } as React.CSSProperties)
                  : undefined
              }
            >
              <div className="board-svg-wrap">
                <BoardSvg
                  pieces={displayPieces}
                  pieceOverrides={pieceOverrides}
                  tornados={displayTornados}
                  isSetup={isSetup}
                  viewColor={viewColor}
                  rotationDeg={(((4 - viewColor) * 90) % 360 + rotateOffset) % 360}
                  legalMoves={isMyTurnToMove ? state.legalMoves : []}
                  isMyTurnToMove={isMyTurnToMove}
                  hoveredMoveId={hoveredMoveId}
                  selectedStackNodeId={selectedStackNodeId}
                  fx={fx}
                  centerDice={centerDice}
                  activeColorIdx={state.phase === "playing" ? state.activeColorIdx : null}
                  stackEnabled={state.rules.stackEnabled}
                  onHoverMove={setHoveredMoveId}
                  onClickPieceOrTile={handleBoardClick}
                />
              </div>

              {/* Subtle status badge corner on board */}
              {state.phase === "playing" && activeTurnMeta && (
                <div className="board-corner-badge">
                  <span
                    className="corner-dot"
                    style={{ background: activeTurnMeta.fill }}
                  />
                  <span>
                    {activeTurnMeta.name}
                    {isMyManualTurn
                      ? "（你）"
                      : isMyTurnSeat && activeSeatObj?.autoPlay
                        ? "（托管）"
                        : ""}
                  </span>
                  {displayTornados.length > 0 && (
                    <span className="corner-tornado-count">
                      风 ×{displayTornados.length}
                    </span>
                  )}
                </div>
              )}
            </div>
          </section>

          {/* Right Rail: Control Dock + Event Log */}
          <aside className="side-rail">
            <ControlDock
              phase={state.phase}
              subPhase={state.subPhase}
              rules={state.rules}
              seats={state.seats}
              pieces={state.pieces}
              rankings={state.rankings}
              mySeatColor={mySeatColor}
              activeColorIdx={state.activeColorIdx}
              lastRoll={state.lastRoll}
              consecutiveSixes={state.consecutiveSixes}
              legalMoves={state.legalMoves}
              isAnimating={isAnimating}
              isMyTurnToRoll={isMyTurnToRoll}
              isMyTurnToMove={isMyTurnToMove}
              isAutoPlay={isMySeatAutoPlay}
              hoveredMoveId={hoveredMoveId}
              selectedStackNodeId={selectedStackNodeId}
              fx={fx}
              connected={connected}
              highlightTornados={false}
              activeTornados={displayTornados}
              onRollDice={actions.rollDice}
              onChooseMove={(moveId) => {
                setSelectedStackNodeId(null);
                setHoveredMoveId(null);
                actions.chooseMove(moveId);
              }}
              onHoverMove={setHoveredMoveId}
              onSelectStackNode={(nodeId) =>
                setSelectedStackNodeId((cur) => (cur === nodeId ? null : nodeId))
              }
              onClearStackSelection={() => setSelectedStackNodeId(null)}
              onToggleAutoPlay={(next) => actions.setAutoPlay(next, mySeatColor ?? undefined)}
            />

            <EventLog logs={state.logs} />
          </aside>
        </div>
        )}
      </main>

      {/* Rules Drawer */}
      <RulesDrawer
        open={rulesOpen}
        phase={state.phase}
        rules={state.rules}
        presets={state.presets}
        activePresetName={state.activePresetName}
        onClose={() => setRulesOpen(false)}
        onUpdateRules={actions.updateRules}
        onApplyPreset={actions.applyPreset}
        onSavePreset={actions.savePreset}
        onDeletePreset={actions.deletePreset}
      />

      {/* Notation Drawer */}
      <NotationDrawer
        open={notationOpen}
        state={state}
        onClose={() => setNotationOpen(false)}
      />

      {/* Winner Celebration Overlay (waits for final move animation) */}
      {isFinished && !isAnimating && winnerMeta && !hideWinnerOverlay && (
        <div className="winner-overlay" role="dialog" aria-modal="true" aria-label="对局结算">
          <div
            className="winner-modal"
            style={{ "--win-accent": winnerMeta.fill } as React.CSSProperties}
          >
            <div className="winner-trophy">
              <Trophy size={42} />
            </div>
            <div className="winner-sparkles">
              <Sparkles size={16} />
              <span>对局结束 · 恭喜胜出</span>
              <Sparkles size={16} />
            </div>
            <h2 className="winner-title">
              <span className="winner-dot" style={{ background: winnerMeta.fill }} />
              {winnerMeta.name} 获胜！
            </h2>
            <p className="winner-owner">
              {(() => {
                const ws = state.seats[winnerMeta.idx];
                if (!ws) return "";
                return ws.mode === "ai" ? "AI 智能电脑" : ws.ownerName || "玩家";
              })()}
            </p>

            <div className="rankings-list">
              {(state.rankings.length > 0 ? state.rankings : [winnerMeta.idx]).map(
                (cIdx, rank) => {
                  const rm = COLOR_METAS[cIdx];
                  const rs = state.seats[cIdx];
                  const finished = state.pieces.filter(
                    (p) => p.colorIdx === cIdx && p.state === "goal"
                  ).length;
                  return (
                    <div
                      key={cIdx}
                      className={`rank-row ${rank === 0 ? "rank-first" : ""}`}
                    >
                      <span className="rank-num">
                        {rank === 0 ? "冠军" : rank === 1 ? "亚军" : rank === 2 ? "季军" : `第 ${rank + 1}`}
                      </span>
                      <span className="rank-color">
                        <i style={{ background: rm.fill }} />
                        <strong>{rm.name}</strong>
                        <small>
                          {rs?.mode === "ai" ? "AI" : rs?.ownerName || ""}
                        </small>
                      </span>
                      <span className="rank-score">
                        {finished}/{state.rules.piecesToWin} 架
                      </span>
                    </div>
                  );
                }
              )}
            </div>

            <div className="winner-notation-row">
              <button
                type="button"
                className="btn-xs btn-secondary winner-notation-btn"
                onClick={() => setNotationOpen(true)}
                title="按 Q 查看/下载棋谱"
              >
                <BookOpen size={13} />
                查看 / 下载棋谱 ({state.notation.length} 步)
                <kbd className="btn-kbd">Q</kbd>
              </button>
            </div>

            {restartReq ? (
              <div className="winner-restart-box">
                <p className="winner-restart-msg">
                  <RotateCcw size={15} />
                  {isMyRestartRequest ? (
                    <span>已向对手发送再来一局邀请，等待确认…</span>
                  ) : (
                    <span>
                      <strong>{restartReq.fromName}</strong>
                      {restartReq.fromColorIdx !== null
                        ? ` (${COLOR_METAS[restartReq.fromColorIdx].name})`
                        : ""}{" "}
                      邀请再来一局
                    </span>
                  )}
                </p>
                <div className="winner-actions">
                  {isMyRestartRequest ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => setHideWinnerOverlay(true)}
                        title="按 V 查看棋盘"
                      >
                        查看棋盘
                        <kbd className="btn-kbd">V</kbd>
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => actions.respondRestart(false)}
                        title="按 Esc / N 取消邀请"
                      >
                        取消邀请
                        <kbd className="btn-kbd">Esc</kbd>
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => actions.respondRestart(false)}
                        title="按 Esc / N 拒绝"
                      >
                        <X size={15} />
                        拒绝
                        <kbd className="btn-kbd">Esc</kbd>
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => actions.respondRestart(true)}
                        title="按 Enter / Y 同意重开"
                      >
                        <Check size={15} />
                        同意重开
                        <kbd className="btn-kbd on-primary">Enter</kbd>
                      </button>
                    </>
                  )}
                </div>
              </div>
            ) : (
              <div className="winner-actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setHideWinnerOverlay(true)}
                  title="按 Esc 或 V 查看棋盘"
                >
                  查看棋盘
                  <kbd className="btn-kbd">Esc</kbd>
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={actions.requestRestart}
                  title="按 Enter 再来一局"
                >
                  <RotateCcw size={16} />
                  再来一局
                  <kbd className="btn-kbd on-primary">Enter</kbd>
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Centered Rematch / Restart Confirmation Modal (mid-game or after closing winner overlay) */}
      {restartReq && !(isFinished && !isAnimating && winnerMeta && !hideWinnerOverlay) && (
        <div
          className="restart-modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="重开确认"
        >
          <div className="restart-modal">
            <div className="restart-modal-icon">
              <RotateCcw size={28} />
            </div>
            <h2 className="restart-modal-title">
              {isFinished ? "再来一局确认" : "重开对局确认"}
            </h2>
            <p className="restart-modal-desc">
              {isMyRestartRequest ? (
                "已发起重开申请，正在等待其他在线玩家确认…"
              ) : (
                <>
                  <strong>{restartReq.fromName}</strong>
                  {restartReq.fromColorIdx !== null
                    ? ` (${COLOR_METAS[restartReq.fromColorIdx].name})`
                    : ""}{" "}
                  {isFinished ? "邀请你再来一局，返回备战界面" : "发起了重新开局申请，是否同意？"}
                </>
              )}
            </p>
            <div className="restart-modal-actions">
              {isMyRestartRequest ? (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => actions.respondRestart(false)}
                  title="按 Esc / N 取消申请"
                >
                  取消申请
                  <kbd className="btn-kbd">Esc</kbd>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => actions.respondRestart(false)}
                    title="按 Esc / N 拒绝"
                  >
                    <X size={15} />
                    拒绝
                    <kbd className="btn-kbd">Esc</kbd>
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => actions.respondRestart(true)}
                    title="按 Enter / Y 同意重开"
                  >
                    <Check size={15} />
                    同意重开
                    <kbd className="btn-kbd on-primary">Enter</kbd>
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Toasts */}
      <div className="toast-stack" aria-live="polite">
        {showRulesNotice && rulesNotice && (
          <div className="toast toast-rule">
            <SlidersHorizontal size={15} />
            <div>
              <strong>{rulesNotice.byName}</strong> 修改了规则
              <div className="toast-sub">{rulesNotice.summary}</div>
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="toast toast-error" role="alert">
            <AlertTriangle size={15} />
            <span>{errorMsg}</span>
            <button
              type="button"
              className="icon-btn-sm"
              onClick={clearError}
              aria-label="关闭提示"
            >
              <X size={14} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
