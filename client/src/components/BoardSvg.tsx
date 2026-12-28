import React, { useMemo } from "react";
import {
  ALL_BOARD_NODES,
  BOARD_NODES,
  COLOR_METAS,
  FLIGHT_SHORTCUTS,
  HANGAR_BOX_BOUNDS,
  INNER_CORNER_POLYGONS,
  getGridCenterPolygon,
  getPieceNodeId
} from "@shared/board";
import type {
  ActiveTornado,
  ColorIdx,
  LegalMoveOption,
  Piece
} from "@shared/types";
import type { PieceVisualPose, VisualFxState } from "../hooks/useGameSocket";

export interface BoardSvgProps {
  pieces: Piece[];
  pieceOverrides: Record<string, PieceVisualPose>;
  tornados: ActiveTornado[];
  isSetup: boolean;
  viewColor: ColorIdx;
  autoRotate: boolean;
  legalMoves: LegalMoveOption[];
  isMyTurnToMove: boolean;
  hoveredMoveId: string | null;
  selectedStackNodeId: string | null;
  fx: VisualFxState;
  centerDice?: { colorIdx: ColorIdx; value: number; rolling: boolean } | null;
  activeColorIdx?: ColorIdx | null;
  stackEnabled: boolean;
  highlightTornados?: boolean;
  onHoverMove: (moveId: string | null) => void;
  onClickPieceOrTile: (nodeId: string, pieceIds: string[]) => void;
}

const CONFETTI_COLORS = [
  COLOR_METAS[0].fill,
  COLOR_METAS[1].fill,
  COLOR_METAS[2].fill,
  COLOR_METAS[3].fill,
  "#2F6F6D",
  "#521220"
];

const MICRO_OFFSETS: Record<number, Array<[number, number]>> = {
  1: [[0, 0]],
  2: [
    [-9, -6],
    [9, 6]
  ],
  3: [
    [0, -10],
    [-10, 7],
    [10, 7]
  ],
  4: [
    [-9, -9],
    [9, -9],
    [-9, 9],
    [9, 9]
  ]
};

// Flat matte semantic accents harmonized with the 4-color palette
const ACCENT_GOAL = "#2F6F6D";
const ACCENT_CAPTURE = COLOR_METAS[0].fill;
const ACCENT_TORNADO = "#4F6272";
const ACCENT_TORNADO_PRESET = "#2F6F6D";
const ACCENT_TORNADO_SPOT = COLOR_METAS[1].stroke;
const ACCENT_JUMP_FLY = COLOR_METAS[1].stroke;
const ACCENT_MOVE = COLOR_METAS[2].stroke;
const ACCENT_SELECT = COLOR_METAS[1].fill;
const INK_PRIMARY = "#232026";

function pointsStr(poly: Array<[number, number]>): string {
  return poly.map(([x, y]) => `${x},${y}`).join(" ");
}

function getPreviewColor(move: LegalMoveOption): string {
  if (move.willGoal) return ACCENT_GOAL;
  if (move.willCapture) return ACCENT_CAPTURE;
  if (move.willHitTornado) return ACCENT_TORNADO;
  if (move.willFly || move.willJump) return ACCENT_JUMP_FLY;
  return ACCENT_MOVE;
}

function DieDots({ value, color }: { value: number; color: string }) {
  const pips: Record<number, Array<[number, number]>> = {
    1: [[0, 0]],
    2: [
      [-9, -9],
      [9, 9]
    ],
    3: [
      [-9, -9],
      [0, 0],
      [9, 9]
    ],
    4: [
      [-9, -9],
      [9, -9],
      [-9, 9],
      [9, 9]
    ],
    5: [
      [-9, -9],
      [9, -9],
      [0, 0],
      [-9, 9],
      [9, 9]
    ],
    6: [
      [-9, -10],
      [9, -10],
      [-9, 0],
      [9, 0],
      [-9, 10],
      [9, 10]
    ]
  };
  const coords = pips[value] ?? pips[1];
  return (
    <>
      {coords.map(([cx, cy], i) => (
        <circle key={i} cx={cx} cy={cy} r={value === 1 ? 5.2 : 3.7} fill={color} />
      ))}
    </>
  );
}

const PLANE_PATH_D =
  "M 19,0 C 16,-3.8 10,-4.4 5,-4.4 L -5,-17.5 L -10,-16.5 L -4.5,-4.2 L -12.5,-3.6 L -16.8,-9.2 L -19.8,-8.4 L -16.5,0 L -19.8,8.4 L -16.8,9.2 L -12.5,3.6 L -4.5,4.2 L -10,16.5 L -5,17.5 L 5,4.4 C 10,4.4 16,3.8 19,0 Z";

const PLANE_RIM_DARK = "#1F1B24";

/**
 * Flat matte top-down miniature aeroplane token pointing along +X (angle = 0°).
 * Uses outer charcoal-ink (#1F1B24) + inner pure-white (#FFFFFF) double rim
 * so pieces pop crisply off both white tile discs and dark/matching tiles.
 */
function PlaneToken({
  colorIdx,
  scale,
  isLegal,
  isElevated
}: {
  colorIdx: ColorIdx;
  scale: number;
  isLegal: boolean;
  isElevated: boolean;
}) {
  const meta = COLOR_METAS[colorIdx];
  return (
    <g
      transform={`scale(${scale})`}
      filter={isElevated ? "url(#ap-shadow-high)" : "url(#ap-shadow-piece)"}
    >
      {isLegal && (
        <circle
          cx="0"
          cy="0"
          r="21.5"
          fill="rgba(255,255,255,0.28)"
          stroke="#FFFFFF"
          strokeWidth="1.6"
          strokeDasharray="4 3"
        />
      )}
      {/* 1. Outer dark charcoal rim (cuts cleanly against white tile disc) */}
      <path
        d={PLANE_PATH_D}
        fill="none"
        stroke={PLANE_RIM_DARK}
        strokeWidth="5.2"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      {/* 2. Inner crisp white separator (separates body from dark rim & matching tiles) */}
      <path
        d={PLANE_PATH_D}
        fill="none"
        stroke="#FFFFFF"
        strokeWidth="2.8"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      {/* 3. Flat solid faction body (richer enamel tone than board tiles) */}
      <path d={PLANE_PATH_D} fill={meta.pieceFill} stroke="none" />
      {/* Flat matte wing markings */}
      <line x1="-3.8" y1="-11.5" x2="-6.5" y2="-11.5" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" opacity="0.9" />
      <line x1="-3.8" y1="11.5" x2="-6.5" y2="11.5" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" opacity="0.9" />
      {/* Matte cockpit canopy */}
      <ellipse cx="6.2" cy="0" rx="4.9" ry="2.2" fill={PLANE_RIM_DARK} opacity="0.82" />
      {/* Center spine line */}
      <line x1="0" y1="0" x2="-12" y2="0" stroke="#FFFFFF" strokeWidth="1.2" strokeLinecap="round" opacity="0.5" />
    </g>
  );
}

/**
 * Upright crisp 1/2/3/4 plane number badge.
 */
function PlaneNumberBadge({
  num,
  colorIdx,
  isMine,
  dx,
  dy,
  small
}: {
  num: number;
  colorIdx: ColorIdx;
  isMine: boolean;
  dx: number;
  dy: number;
  small?: boolean;
}) {
  const meta = COLOR_METAS[colorIdx];
  const r = small ? 7.6 : isMine ? 9.2 : 8.1;
  return (
    <g transform={`translate(${dx}, ${dy})`} style={{ pointerEvents: "none" }}>
      <circle
        cx="0"
        cy="0"
        r={r}
        fill={isMine ? meta.badgeBg : "#FFFFFF"}
        stroke={isMine ? "#FFFFFF" : meta.stroke}
        strokeWidth={isMine ? 1.6 : 1.4}
      />
      <text
        x="0"
        y={small ? 3.1 : 3.4}
        textAnchor="middle"
        fontSize={small ? "9" : isMine ? "10.5" : "9.5"}
        fontWeight="800"
        fill={isMine ? "#FFFFFF" : meta.dark}
        style={{ userSelect: "none" }}
      >
        {num}
      </text>
    </g>
  );
}

function TornadoVortex({
  x,
  y,
  label,
  counterRot,
  isPreset,
  highlighted
}: {
  x: number;
  y: number;
  label: string;
  counterRot: number;
  isPreset?: boolean;
  highlighted?: boolean;
}) {
  const strokeMain = isPreset ? ACCENT_TORNADO_PRESET : ACCENT_TORNADO;
  const strokeAlt = isPreset ? "#5C8E8B" : COLOR_METAS[2].stroke;
  const badgeBg = isPreset ? ACCENT_TORNADO_PRESET : highlighted ? ACCENT_TORNADO_SPOT : INK_PRIMARY;
  return (
    <g transform={`translate(${x}, ${y})`}>
      {/* Pulsing flat spotlight ring when T key highlights tornados */}
      {highlighted && (
        <g style={{ pointerEvents: "none" }}>
          <circle
            cx="0"
            cy="0"
            r="31"
            fill="rgba(181,148,69,0.16)"
            stroke={ACCENT_TORNADO_SPOT}
            strokeWidth="3.2"
            strokeDasharray="7 5"
            className="ap-pulse-ring"
          />
          <circle
            cx="0"
            cy="0"
            r="26"
            fill="none"
            stroke={ACCENT_TORNADO_SPOT}
            strokeWidth="2"
          />
        </g>
      )}
      <g>
        <animateTransform
          attributeName="transform"
          type="rotate"
          from="0 0 0"
          to="360 0 0"
          dur={isPreset ? "4.8s" : "2.2s"}
          repeatCount="indefinite"
        />
        <circle
          cx="0"
          cy="0"
          r={isPreset ? 20 : 22.5}
          fill={isPreset ? "#E6F0EF" : "#EAEEF2"}
          stroke={strokeMain}
          strokeWidth={isPreset ? 2 : 2.5}
          strokeDasharray={isPreset ? "6 4" : "10 5"}
        />
        <path
          d="M 0,0 C 5,-6 12,-4 12,4 C 12,13 -1,16 -9,10 C -17,3 -14,-11 -3,-15 C 8,-18 19,-10 19,2"
          fill="none"
          stroke={strokeMain}
          strokeWidth={isPreset ? 2.3 : 3}
          strokeLinecap="round"
        />
        <path
          d="M 0,0 C -5,6 -12,4 -12,-4 C -12,-13 1,-16 9,-10 C 17,-3 14,11 3,15 C -8,18 -19,10 -19,-2"
          fill="none"
          stroke={strokeAlt}
          strokeWidth={isPreset ? 1.8 : 2.1}
          strokeLinecap="round"
          opacity="0.88"
        />
        <circle cx="0" cy="0" r={isPreset ? 3.2 : 4} fill="#FFFFFF" stroke={strokeMain} strokeWidth="1.6" />
      </g>
      {/* Upright countdown / preset badge */}
      <g transform={`rotate(${counterRot}) translate(0, -25)`}>
        <rect
          x={label.length > 2 ? -18 : -13}
          y="-9"
          width={label.length > 2 ? 36 : 26}
          height="16.5"
          rx="8"
          fill={badgeBg}
          stroke="#FFFFFF"
          strokeWidth="1.5"
        />
        <text
          x="0"
          y="2.7"
          textAnchor="middle"
          fontSize="10"
          fontWeight="800"
          fill="#FFFFFF"
          style={{ pointerEvents: "none", userSelect: "none" }}
        >
          {label}
        </text>
      </g>
    </g>
  );
}

export function BoardSvg({
  pieces,
  pieceOverrides,
  tornados,
  isSetup,
  viewColor,
  autoRotate,
  legalMoves,
  isMyTurnToMove,
  hoveredMoveId,
  selectedStackNodeId,
  fx,
  centerDice = null,
  activeColorIdx = null,
  stackEnabled,
  highlightTornados = false,
  onHoverMove,
  onClickPieceOrTile
}: BoardSvgProps) {
  const rotation = autoRotate ? ((4 - viewColor) * 90) % 360 : 0;
  const counterRot = -rotation;

  const ringNodes = useMemo(
    () => ALL_BOARD_NODES.filter((n) => n.group === "ring"),
    []
  );
  const homeNodes = useMemo(
    () => ALL_BOARD_NODES.filter((n) => n.group === "home"),
    []
  );
  const goalNodes = useMemo(
    () => ALL_BOARD_NODES.filter((n) => n.group === "goal"),
    []
  );
  const hangarNodes = useMemo(
    () => ALL_BOARD_NODES.filter((n) => n.group === "hangar"),
    []
  );
  const launchNodes = useMemo(
    () => ALL_BOARD_NODES.filter((n) => n.group === "launch"),
    []
  );

  const activeTornadoRingSet = useMemo(
    () => new Set(tornados.map((t) => t.ringIndex)),
    [tornados]
  );

  const legalByNode = useMemo(() => {
    const map = new Map<string, LegalMoveOption[]>();
    if (!isMyTurnToMove) return map;
    for (const mv of legalMoves) {
      const list = map.get(mv.fromNodeId);
      if (list) list.push(mv);
      else map.set(mv.fromNodeId, [mv]);
    }
    return map;
  }, [isMyTurnToMove, legalMoves]);

  const legalPieceIds = useMemo(() => {
    const set = new Set<string>();
    if (!isMyTurnToMove) return set;
    for (const mv of legalMoves) {
      for (const pid of mv.pieceIds) set.add(pid);
    }
    return set;
  }, [isMyTurnToMove, legalMoves]);

  const hoveredMove = useMemo(() => {
    if (!hoveredMoveId) return null;
    return legalMoves.find((m) => m.moveId === hoveredMoveId) ?? null;
  }, [hoveredMoveId, legalMoves]);

  const { stationaryGroups, animatedPieces } = useMemo(() => {
    const groups = new Map<string, Piece[]>();
    const animated: Array<{ piece: Piece; pose: PieceVisualPose }> = [];
    for (const p of pieces) {
      const ov = pieceOverrides[p.id];
      if (ov) {
        if (!ov.hidden) {
          animated.push({ piece: p, pose: ov });
        }
        continue;
      }
      const nodeId = getPieceNodeId(p);
      const list = groups.get(nodeId);
      if (list) list.push(p);
      else groups.set(nodeId, [p]);
    }
    // Keep piece order deterministic by colorIdx then pieceIndex
    for (const list of groups.values()) {
      list.sort((a, b) => a.colorIdx - b.colorIdx || a.pieceIndex - b.pieceIndex);
    }
    animated.sort((a, b) => Number(Boolean(a.pose.elevated)) - Number(Boolean(b.pose.elevated)));
    return { stationaryGroups: groups, animatedPieces: animated };
  }, [pieces, pieceOverrides]);

  const allPieceIdsByNode = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const p of pieces) {
      const nodeId = getPieceNodeId(p);
      const list = map.get(nodeId);
      if (list) list.push(p.id);
      else map.set(nodeId, [p.id]);
    }
    return map;
  }, [pieces]);

  const previewPathData = useMemo(() => {
    if (!hoveredMove || hoveredMove.previewPath.length < 2) return null;
    const pts = hoveredMove.previewPath
      .map((id) => BOARD_NODES[id]?.anchor)
      .filter((a): a is { x: number; y: number } => Boolean(a));
    if (pts.length < 2) return null;
    const d = pts.map((pt, i) => `${i === 0 ? "M" : "L"} ${pt.x} ${pt.y}`).join(" ");
    const end = pts[pts.length - 1];
    return { d, end, color: getPreviewColor(hoveredMove) };
  }, [hoveredMove]);

  const shockwaveAnchor = fx.shockwaveNodeId ? BOARD_NODES[fx.shockwaveNodeId]?.anchor : null;
  const airCaptureAnchor = fx.airCaptureNodeId ? BOARD_NODES[fx.airCaptureNodeId]?.anchor : null;
  const confettiAnchor = fx.confettiNodeId ? BOARD_NODES[fx.confettiNodeId]?.anchor : null;
  const tornadoFlashAnchor =
    fx.tornadoFlashRing !== null ? BOARD_NODES[`ring_${fx.tornadoFlashRing}`]?.anchor : null;
  const displayDice =
    centerDice ??
    (fx.rollingDice
      ? { colorIdx: fx.rollingDice.colorIdx, value: fx.rollingDice.value, rolling: true }
      : null);

  return (
    <svg
      viewBox="0 0 1000 1000"
      className="ap-board-svg"
      style={{
        width: "100%",
        height: "100%",
        display: "block",
        userSelect: "none",
        touchAction: "manipulation"
      }}
      role="img"
      aria-label="传统飞行棋棋盘"
    >
      <defs>
        <style>{`
          @keyframes ap-pulse-ring {
            0%, 100% { transform: scale(1); opacity: 0.92; }
            50% { transform: scale(1.18); opacity: 0.48; }
          }
          @keyframes ap-hangar-pulse {
            0%, 100% { opacity: 0.95; stroke-width: 5.5; }
            50% { opacity: 0.35; stroke-width: 3; }
          }
          @keyframes ap-dash-flow {
            from { stroke-dashoffset: 28; }
            to { stroke-dashoffset: 0; }
          }
          @keyframes ap-shockwave {
            0% { transform: scale(0.35); opacity: 0.95; }
            100% { transform: scale(2.35); opacity: 0; }
          }
          @keyframes ap-confetti-pop {
            0% { transform: scale(0.2) rotate(0deg); opacity: 1; }
            100% { transform: scale(1.6) rotate(100deg); opacity: 0; }
          }
          .ap-pulse-ring {
            transform-box: fill-box;
            transform-origin: center;
            animation: ap-pulse-ring 1.15s ease-in-out infinite;
          }
          .ap-hangar-pulse {
            animation: ap-hangar-pulse 1.3s ease-in-out infinite;
          }
          .ap-dash-flow {
            animation: ap-dash-flow 0.7s linear infinite;
          }
          .ap-shockwave {
            transform-box: fill-box;
            transform-origin: center;
            animation: ap-shockwave 0.52s ease-out infinite;
          }
          .ap-confetti {
            transform-box: fill-box;
            transform-origin: center;
            animation: ap-confetti-pop 0.65s ease-out infinite;
          }
          .ap-clickable {
            cursor: pointer;
          }
          .ap-tile-edit:hover {
            opacity: 0.88;
          }
        `}</style>

        <filter id="ap-shadow-piece" x="-40%" y="-40%" width="180%" height="180%">
          <feDropShadow dx="1" dy="2.4" stdDeviation="1.6" floodColor="#1F1B24" floodOpacity="0.36" />
        </filter>
        <filter id="ap-shadow-high" x="-60%" y="-60%" width="220%" height="220%">
          <feDropShadow dx="0" dy="7" stdDeviation="4" floodColor="#232026" floodOpacity="0.26" />
        </filter>
      </defs>

      {/* Flat matte warm-parchment outer board frame */}
      <rect
        x="16"
        y="16"
        width="968"
        height="968"
        rx="28"
        fill="#E8E2D8"
        stroke="#CFC9BE"
        strokeWidth="3"
      />
      <rect
        x="30"
        y="30"
        width="940"
        height="940"
        rx="20"
        fill="#FAF7F2"
        stroke="#DDD7CE"
        strokeWidth="2"
      />

      {/* Rotatable board group */}
      <g transform={rotation !== 0 ? `rotate(${rotation} 500 500)` : undefined}>
        {/* Subtle matte crosshair hairlines */}
        <g opacity="0.45">
          <line x1="50" y1="500" x2="950" y2="500" stroke="#DDD7CE" strokeWidth="1.5" strokeDasharray="6 8" />
          <line x1="500" y1="50" x2="500" y2="950" stroke="#DDD7CE" strokeWidth="1.5" strokeDasharray="6 8" />
        </g>

        {/* Hangar boxes */}
        {HANGAR_BOX_BOUNDS.map((box) => {
          const meta = COLOR_METAS[box.colorIdx];
          const cx = box.x + box.width / 2;
          const cy = box.y + box.height / 2;
          const isActiveHangar = !isSetup && activeColorIdx === box.colorIdx;
          return (
            <g key={`hangar-box-${box.colorIdx}`}>
              {isActiveHangar && (
                <rect
                  x={box.x - 7}
                  y={box.y - 7}
                  width={box.width + 14}
                  height={box.height + 14}
                  rx="25"
                  fill="none"
                  stroke={meta.fill}
                  strokeWidth="5"
                  className="ap-hangar-pulse"
                  style={{ pointerEvents: "none" }}
                />
              )}
              <rect
                x={box.x}
                y={box.y}
                width={box.width}
                height={box.height}
                rx="20"
                fill={isActiveHangar ? meta.tileFill : meta.soft}
                stroke={isActiveHangar ? meta.dark : meta.stroke}
                strokeWidth={isActiveHangar ? 4.5 : isSetup ? 3 : 2.5}
                filter={isActiveHangar ? "url(#ap-shadow-piece)" : undefined}
              />
              <rect
                x={box.x + 8}
                y={box.y + 8}
                width={box.width - 16}
                height={box.height - 16}
                rx="14"
                fill="none"
                stroke={isActiveHangar ? "#FFFFFF" : meta.fill}
                strokeWidth={isActiveHangar ? 2.2 : 1.4}
                strokeDasharray="6 5"
                opacity={isActiveHangar ? 0.92 : 0.6}
              />
              {/* Upright color label in hangar */}
              <g transform={`translate(${cx}, ${cy}) rotate(${counterRot})`}>
                <rect
                  x={isActiveHangar ? -38 : -28}
                  y={isActiveHangar ? -12 : -11}
                  width={isActiveHangar ? 76 : 56}
                  height={isActiveHangar ? 24 : 22}
                  rx={isActiveHangar ? 12 : 11}
                  fill={isActiveHangar ? meta.dark : meta.fill}
                  stroke="#FFFFFF"
                  strokeWidth={isActiveHangar ? 2 : 1.5}
                />
                <text
                  x="0"
                  y="4.2"
                  textAnchor="middle"
                  fontSize={isActiveHangar ? "11" : "12"}
                  fontWeight="800"
                  fill="#FFFFFF"
                  style={{ pointerEvents: "none" }}
                >
                  {isActiveHangar ? `${meta.shortName} · 行动中` : meta.name}
                </text>
              </g>
            </g>
          );
        })}

        {/* Flight shortcuts layer */}
        <g>
          {FLIGHT_SHORTCUTS.map((fs) => {
            const s = BOARD_NODES[fs.startNodeId].anchor;
            const e = BOARD_NODES[fs.endNodeId].anchor;
            const meta = COLOR_METAS[fs.colorIdx];
            const mx = (s.x + e.x) / 2;
            const my = (s.y + e.y) / 2;
            const ang = (Math.atan2(e.y - s.y, e.x - s.x) * 180) / Math.PI;
            return (
              <g key={`flight-${fs.colorIdx}`} opacity="0.8">
                <line
                  x1={s.x}
                  y1={s.y}
                  x2={e.x}
                  y2={e.y}
                  stroke="#FFFFFF"
                  strokeWidth="10"
                  strokeLinecap="round"
                  opacity="0.8"
                />
                <line
                  x1={s.x}
                  y1={s.y}
                  x2={e.x}
                  y2={e.y}
                  stroke={meta.stroke}
                  strokeWidth="4.6"
                  strokeDasharray="10 8"
                  strokeLinecap="round"
                />
                {[0.28, 0.72].map((t) => {
                  const cx = s.x + (e.x - s.x) * t;
                  const cy = s.y + (e.y - s.y) * t;
                  return (
                    <g key={t} transform={`translate(${cx}, ${cy}) rotate(${ang})`}>
                      <path
                        d="M -6,-7 L 5,0 L -6,7"
                        fill="none"
                        stroke={meta.dark}
                        strokeWidth="2.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </g>
                  );
                })}
                <g transform={`translate(${mx}, ${my}) rotate(${ang})`} opacity="0.24">
                  <path
                    d="M 10,0 L -4,-9 L -6,-7 L -2,0 L -6,7 L -4,9 Z"
                    fill={meta.dark}
                  />
                </g>
              </g>
            );
          })}
        </g>

        {/* Inner elbow corner filler squares (4) */}
        <g style={{ pointerEvents: "none" }}>
          {INNER_CORNER_POLYGONS.map((poly, idx) => (
            <g key={`inner-corner-${idx}`}>
              <polygon
                points={pointsStr(poly)}
                fill="#DDD8CF"
                stroke="#FAF7F2"
                strokeWidth="2.6"
                strokeLinejoin="round"
              />
              <polygon
                points={pointsStr(poly)}
                fill="none"
                stroke="#B8B1A5"
                strokeWidth="0.9"
                strokeLinejoin="round"
                opacity="0.7"
              />
            </g>
          ))}
        </g>

        {/* Outer ring tiles (52) */}
        <g>
          {ringNodes.map((node) => {
            if (!node.polygon) return null;
            const meta = COLOR_METAS[node.colorIdx];
            const ringIdx = node.ringIndex!;
            const hasActiveTornado = activeTornadoRingSet.has(ringIdx);
            const isFlightStart = FLIGHT_SHORTCUTS.some((fs) => fs.startRing === ringIdx);
            const isFlightEnd = FLIGHT_SHORTCUTS.some((fs) => fs.endRing === ringIdx);
            const isSelected = selectedStackNodeId === node.id;

            const handleTileClick = () => {
              const pids = allPieceIdsByNode.get(node.id) ?? [];
              onClickPieceOrTile(node.id, pids);
            };

            return (
              <g
                key={node.id}
                className={legalByNode.has(node.id) ? "ap-clickable" : undefined}
                onClick={handleTileClick}
              >
                <polygon
                  points={pointsStr(node.polygon)}
                  fill={meta.tileFill}
                  stroke="#FAF7F2"
                  strokeWidth={2.6}
                  strokeLinejoin="round"
                />
                <polygon
                  points={pointsStr(node.polygon)}
                  fill="none"
                  stroke={meta.dark}
                  strokeWidth="0.9"
                  strokeLinejoin="round"
                  opacity="0.45"
                />
                <circle
                  cx={node.anchor.x}
                  cy={node.anchor.y}
                  r={node.shape === "bevel_tri" ? 12.5 : 19}
                  fill="#FFFFFF"
                  stroke={isSelected ? ACCENT_SELECT : meta.stroke}
                  strokeWidth={isSelected ? 3.5 : 1.7}
                />
                {isFlightStart && !hasActiveTornado && (
                  <g transform={`translate(${node.anchor.x}, ${node.anchor.y}) rotate(${node.angle})`} opacity="0.62">
                    <path d="M 8,0 L -3,-6 L -1,0 L -3,6 Z" fill={meta.stroke} />
                  </g>
                )}
                {isFlightEnd && !hasActiveTornado && (
                  <circle
                    cx={node.anchor.x}
                    cy={node.anchor.y}
                    r="6"
                    fill="none"
                    stroke={meta.stroke}
                    strokeWidth="2"
                    strokeDasharray="3 2"
                    opacity="0.62"
                  />
                )}
              </g>
            );
          })}
        </g>

        {/* Home runway tiles (20) */}
        <g>
          {homeNodes.map((node) => {
            if (!node.polygon) return null;
            const meta = COLOR_METAS[node.colorIdx];
            const isSelected = selectedStackNodeId === node.id;
            return (
              <g
                key={node.id}
                className={legalByNode.has(node.id) ? "ap-clickable" : undefined}
                onClick={() => onClickPieceOrTile(node.id, allPieceIdsByNode.get(node.id) ?? [])}
              >
                <polygon
                  points={pointsStr(node.polygon)}
                  fill={meta.tileFill}
                  stroke="#FAF7F2"
                  strokeWidth="2.6"
                  strokeLinejoin="round"
                />
                <circle
                  cx={node.anchor.x}
                  cy={node.anchor.y}
                  r="19"
                  fill="#FFFFFF"
                  stroke={isSelected ? ACCENT_SELECT : meta.stroke}
                  strokeWidth={isSelected ? 3.5 : 1.8}
                />
                {node.isAirCross ? (
                  <g transform={`translate(${node.anchor.x}, ${node.anchor.y})`} opacity="0.6">
                    <circle cx="0" cy="0" r="11" fill="none" stroke={meta.stroke} strokeWidth="1.6" strokeDasharray="3 2" />
                    <line x1="-10" y1="0" x2="10" y2="0" stroke={meta.stroke} strokeWidth="1.5" />
                    <line x1="0" y1="-10" x2="0" y2="10" stroke={meta.stroke} strokeWidth="1.5" />
                  </g>
                ) : (
                  <g transform={`translate(${node.anchor.x}, ${node.anchor.y}) rotate(${node.angle})`} opacity="0.52">
                    <path d="M -5,-7 L 5,0 L -5,7" fill="none" stroke={meta.stroke} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                  </g>
                )}
              </g>
            );
          })}
        </g>

        {/* Center goal zone */}
        <g>
          <polygon
            points={getGridCenterPolygon()}
            fill="#FFFFFF"
            stroke="#CFC9BE"
            strokeWidth="3"
          />
          {goalNodes.map((node) => {
            if (!node.polygon) return null;
            const meta = COLOR_METAS[node.colorIdx];
            return (
              <g key={node.id}>
                <polygon
                  points={pointsStr(node.polygon)}
                  fill={meta.tileFill}
                  stroke="#FAF7F2"
                  strokeWidth="3"
                  strokeLinejoin="round"
                />
                <g transform={`translate(${node.anchor.x}, ${node.anchor.y})`} opacity="0.46">
                  <polygon
                    points="0,-10 2.9,-3.1 10,-3.1 4.2,1.6 6.4,8.6 0,4.2 -6.4,8.6 -4.2,1.6 -10,-3.1 -2.9,-3.1"
                    fill="#FFFFFF"
                  />
                </g>
              </g>
            );
          })}
          {/* Flat matte center medallion */}
          <circle cx="500" cy="500" r="19" fill="#F4EDD8" stroke={COLOR_METAS[1].stroke} strokeWidth="2.5" />
          <polygon
            points="500,486 504,496 514,500 504,504 500,514 496,504 486,500 496,496"
            fill={COLOR_METAS[1].fill}
          />
        </g>

        {/* Hangar pads (16) */}
        <g>
          {hangarNodes.map((node) => {
            const meta = COLOR_METAS[node.colorIdx];
            return (
              <g
                key={node.id}
                className={legalByNode.has(node.id) ? "ap-clickable" : undefined}
                onClick={() => onClickPieceOrTile(node.id, allPieceIdsByNode.get(node.id) ?? [])}
              >
                <circle
                  cx={node.anchor.x}
                  cy={node.anchor.y}
                  r="24"
                  fill="#FFFFFF"
                  stroke={meta.stroke}
                  strokeWidth="2.5"
                />
                <circle
                  cx={node.anchor.x}
                  cy={node.anchor.y}
                  r="17"
                  fill={meta.soft}
                  stroke={meta.fill}
                  strokeWidth="1.2"
                  strokeDasharray="3 2"
                />
              </g>
            );
          })}
        </g>

        {/* Launch pads (4) + arrow to ring entry */}
        <g>
          {launchNodes.map((node) => {
            const meta = COLOR_METAS[node.colorIdx];
            const firstRing = BOARD_NODES[`ring_${node.colorIdx * 13}`].anchor;
            return (
              <g
                key={node.id}
                className={legalByNode.has(node.id) ? "ap-clickable" : undefined}
                onClick={() => onClickPieceOrTile(node.id, allPieceIdsByNode.get(node.id) ?? [])}
              >
                <line
                  x1={node.anchor.x}
                  y1={node.anchor.y}
                  x2={firstRing.x}
                  y2={firstRing.y}
                  stroke={meta.stroke}
                  strokeWidth="3.2"
                  strokeDasharray="5 4"
                  strokeLinecap="round"
                  opacity="0.75"
                />
                <circle
                  cx={node.anchor.x}
                  cy={node.anchor.y}
                  r="23"
                  fill="#FFFFFF"
                  stroke={meta.stroke}
                  strokeWidth="2.8"
                />
                <circle cx={node.anchor.x} cy={node.anchor.y} r="16" fill={meta.soft} />
                <g transform={`translate(${node.anchor.x}, ${node.anchor.y}) rotate(${node.angle})`} opacity="0.75">
                  <path d="M -6,-6 L 6,0 L -6,6" fill="none" stroke={meta.dark} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                </g>
              </g>
            );
          })}
        </g>

        {/* Active tornados */}
        {tornados.map((t) => {
          const node = BOARD_NODES[`ring_${t.ringIndex}`];
          if (!node) return null;
          const label = t.remainingRounds === null ? "∞" : `${t.remainingRounds}`;
          return (
            <TornadoVortex
              key={t.id}
              x={node.anchor.x}
              y={node.anchor.y}
              label={label}
              counterRot={counterRot}
              highlighted={highlightTornados}
            />
          );
        })}

        {/* Selected stack highlight ring */}
        {selectedStackNodeId && BOARD_NODES[selectedStackNodeId] && (
          <g
            transform={`translate(${BOARD_NODES[selectedStackNodeId].anchor.x}, ${BOARD_NODES[selectedStackNodeId].anchor.y})`}
            style={{ pointerEvents: "none" }}
          >
            <circle
              cx="0"
              cy="0"
              r="28"
              fill="rgba(181,148,69,0.16)"
              stroke={ACCENT_SELECT}
              strokeWidth="3.5"
              className="ap-pulse-ring"
            />
          </g>
        )}

        {/* Hovered move preview dotted path */}
        {previewPathData && (
          <g style={{ pointerEvents: "none" }}>
            <path
              d={previewPathData.d}
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="8.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity="0.88"
            />
            <path
              d={previewPathData.d}
              fill="none"
              stroke={previewPathData.color}
              strokeWidth="4.6"
              strokeDasharray="10 8"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="ap-dash-flow"
            />
            <g transform={`translate(${previewPathData.end.x}, ${previewPathData.end.y})`}>
              <circle
                cx="0"
                cy="0"
                r="24"
                fill="none"
                stroke={previewPathData.color}
                strokeWidth="4"
                className="ap-pulse-ring"
              />
              <circle cx="0" cy="0" r="6" fill={previewPathData.color} stroke="#FFFFFF" strokeWidth="2" />
            </g>
          </g>
        )}

        {/* Shockwave / Air Capture / Tornado Flash / Confetti FX */}
        {tornadoFlashAnchor && (
          <g
            transform={`translate(${tornadoFlashAnchor.x}, ${tornadoFlashAnchor.y})`}
            style={{ pointerEvents: "none" }}
          >
            <circle cx="0" cy="0" r="24" fill="rgba(79,98,114,0.18)" stroke={ACCENT_TORNADO} strokeWidth="4.5" className="ap-shockwave" />
            <circle cx="0" cy="0" r="18" fill="none" stroke={ACCENT_TORNADO_PRESET} strokeWidth="3" className="ap-shockwave" />
          </g>
        )}

        {shockwaveAnchor && (
          <g
            transform={`translate(${shockwaveAnchor.x}, ${shockwaveAnchor.y})`}
            style={{ pointerEvents: "none" }}
          >
            <circle cx="0" cy="0" r="22" fill="rgba(122,31,51,0.18)" stroke={ACCENT_CAPTURE} strokeWidth="4.8" className="ap-shockwave" />
            <circle cx="0" cy="0" r="14" fill="none" stroke={ACCENT_SELECT} strokeWidth="3.2" className="ap-shockwave" />
          </g>
        )}

        {airCaptureAnchor && (
          <g
            transform={`translate(${airCaptureAnchor.x}, ${airCaptureAnchor.y})`}
            style={{ pointerEvents: "none" }}
          >
            <g className="ap-shockwave">
              <circle cx="0" cy="0" r="28" fill="rgba(181,148,69,0.2)" stroke={ACCENT_SELECT} strokeWidth="4" />
              <line x1="-25" y1="-25" x2="25" y2="25" stroke={ACCENT_CAPTURE} strokeWidth="4.2" strokeLinecap="round" />
              <line x1="25" y1="-25" x2="-25" y2="25" stroke={ACCENT_CAPTURE} strokeWidth="4.2" strokeLinecap="round" />
            </g>
          </g>
        )}

        {confettiAnchor && (
          <g
            transform={`translate(${confettiAnchor.x}, ${confettiAnchor.y})`}
            style={{ pointerEvents: "none" }}
          >
            <g className="ap-confetti">
              <circle cx="0" cy="0" r="46" fill="none" />
              {CONFETTI_COLORS.map((c, idx) => {
                const rad = (idx * Math.PI * 2) / CONFETTI_COLORS.length;
                const x1 = Math.cos(rad) * 26;
                const y1 = Math.sin(rad) * 26;
                const x2 = Math.cos(rad + 0.5) * 40;
                const y2 = Math.sin(rad + 0.5) * 40;
                return (
                  <g key={`${c}-${idx}`}>
                    <circle cx={x1} cy={y1} r="4.8" fill={c} />
                    <rect x={x2 - 4} y={y2 - 3} width="8" height="6" rx="1.5" fill={c} />
                  </g>
                );
              })}
            </g>
          </g>
        )}

        {/* Stationary pieces grouped by node */}
        <g>
          {Array.from(stationaryGroups.entries()).map(([nodeId, group]) => {
            const node = BOARD_NODES[nodeId];
            if (!node) return null;
            const count = group.length;
            const offsets = MICRO_OFFSETS[Math.min(count, 4)] ?? MICRO_OFFSETS[4];
            const nodeMoves = legalByNode.get(nodeId) ?? [];
            const nodeHasLegal = nodeMoves.length > 0;
            const firstMove = nodeMoves[0];

            const colorCounts = new Map<ColorIdx, number>();
            for (const p of group) {
              colorCounts.set(p.colorIdx, (colorCounts.get(p.colorIdx) ?? 0) + 1);
            }
            const showSingleStackBadge =
              count >= 2 &&
              colorCounts.size === 1 &&
              node.group !== "launch" &&
              (node.group === "ring" ||
                node.group === "home" ||
                node.group === "goal" ||
                stackEnabled);

            const baseScale = count === 1 ? 1.12 : count === 2 ? 0.94 : 0.84;
            const isHovered = Boolean(
              hoveredMoveId && nodeMoves.some((m) => m.moveId === hoveredMoveId)
            );
            const repPiece = group[0];

            return (
              <g
                key={`node-pieces-${nodeId}`}
                className={nodeHasLegal ? "ap-clickable" : undefined}
                onMouseEnter={
                  firstMove ? () => onHoverMove(firstMove.moveId) : undefined
                }
                onMouseLeave={firstMove ? () => onHoverMove(null) : undefined}
                onClick={() =>
                  onClickPieceOrTile(
                    nodeId,
                    allPieceIdsByNode.get(nodeId) ?? group.map((g) => g.id)
                  )
                }
              >
                {/* Pulsing flat ring underneath clickable legal node */}
                {nodeHasLegal && (
                  <g transform={`translate(${node.anchor.x}, ${node.anchor.y})`} style={{ pointerEvents: "none" }}>
                    <circle
                      cx="0"
                      cy="0"
                      r="25"
                      fill={isHovered ? "rgba(181,148,69,0.22)" : "rgba(90,103,196,0.18)"}
                      stroke={isHovered ? ACCENT_SELECT : ACCENT_MOVE}
                      strokeWidth={isHovered ? 3.8 : 3}
                      className="ap-pulse-ring"
                    />
                  </g>
                )}

                {/* Render each piece with micro-offset so none obscure each other */}
                {group.map((p, idx) => {
                  const [ox, oy] = offsets[idx % offsets.length];
                  const isLegal = legalPieceIds.has(p.id);
                  const tx = node.anchor.x + (count === 1 ? 0 : ox);
                  const ty = node.anchor.y + (count === 1 ? 0 : oy);
                  return (
                    <g
                      key={p.id}
                      transform={`translate(${tx}, ${ty})`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onClickPieceOrTile(nodeId, [p.id]);
                      }}
                    >
                      <g transform={`rotate(${node.angle})`}>
                        <PlaneToken
                          colorIdx={p.colorIdx}
                          scale={isHovered && isLegal ? baseScale * 1.12 : baseScale}
                          isLegal={isLegal}
                          isElevated={isHovered && isLegal}
                        />
                      </g>
                      {/* Upright 1-4 badge on single piece or mixed-color group */}
                      {!showSingleStackBadge && (
                        <g transform={`rotate(${counterRot})`}>
                          <PlaneNumberBadge
                            num={p.pieceIndex + 1}
                            colorIdx={p.colorIdx}
                            isMine={p.colorIdx === viewColor}
                            dx={count === 1 ? 13 : 9}
                            dy={count === 1 ? 12 : 9}
                            small={count > 1}
                          />
                        </g>
                      )}
                    </g>
                  );
                })}

                {/* Upright stack badge (×k) + representative plane number on same-color stack */}
                {showSingleStackBadge && (
                  <g
                    transform={`translate(${node.anchor.x}, ${node.anchor.y}) rotate(${counterRot})`}
                    style={{ pointerEvents: "none" }}
                  >
                    <g transform="translate(16, -15)">
                      <circle
                        cx="0"
                        cy="0"
                        r="11.5"
                        fill={COLOR_METAS[repPiece.colorIdx].badgeBg}
                        stroke="#FFFFFF"
                        strokeWidth="1.8"
                      />
                      <text
                        x="0"
                        y="3.8"
                        textAnchor="middle"
                        fontSize="10.5"
                        fontWeight="800"
                        fill="#FFFFFF"
                      >
                        ×{count}
                      </text>
                    </g>
                    <PlaneNumberBadge
                      num={repPiece.pieceIndex + 1}
                      colorIdx={repPiece.colorIdx}
                      isMine={repPiece.colorIdx === viewColor}
                      dx={-14}
                      dy={13}
                      small
                    />
                  </g>
                )}
              </g>
            );
          })}
        </g>

        {/* Actively animated pieces (drawn on top) */}
        <g style={{ pointerEvents: "none" }}>
          {animatedPieces.map(({ piece, pose }) => (
            <g
              key={`anim-${piece.id}`}
              transform={`translate(${pose.x}, ${pose.y}) rotate(${pose.angle})`}
            >
              <PlaneToken
                colorIdx={piece.colorIdx}
                scale={pose.scale * 1.1}
                isLegal={false}
                isElevated={Boolean(pose.elevated)}
              />
            </g>
          ))}
        </g>

        {/* Persistent upright die indicator at center medallion */}
        {displayDice && (
          <g
            transform={`translate(500, 500) rotate(${counterRot})${displayDice.rolling ? " scale(1.08)" : ""}`}
            style={{ pointerEvents: "none" }}
          >
            <rect
              x="-24"
              y="-24"
              width="48"
              height="48"
              rx="10"
              fill="#FFFFFF"
              stroke={COLOR_METAS[displayDice.colorIdx].stroke}
              strokeWidth="4"
              filter={displayDice.rolling ? "url(#ap-shadow-high)" : "url(#ap-shadow-piece)"}
            />
            <DieDots
              value={displayDice.value}
              color={COLOR_METAS[displayDice.colorIdx].stroke}
            />
          </g>
        )}
      </g>
    </svg>
  );
}
