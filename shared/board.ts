import type { ColorIdx, Piece } from "./types.js";

export interface ColorMeta {
  idx: ColorIdx;
  key: "red" | "yellow" | "blue" | "green";
  name: string;
  shortName: string;
  fill: string;
  tileFill: string;
  pieceFill: string;
  soft: string;
  stroke: string;
  dark: string;
  badgeBg: string;
}

export const COLOR_METAS: readonly ColorMeta[] = [
  { idx: 0, key: "red",    name: "砖红方", shortName: "砖红", fill: "#AD3C38", tileFill: "#DF9E9B", pieceFill: "#9E2B28", soft: "#F2D5D3", stroke: "#7A221F", dark: "#5C1614", badgeBg: "#6E1D1A" },
  { idx: 1, key: "yellow", name: "古铜方", shortName: "古铜", fill: "#C99F3D", tileFill: "#E7CE8A", pieceFill: "#B88824", soft: "#F4E8C6", stroke: "#8C6B1F", dark: "#694F14", badgeBg: "#755817" },
  { idx: 2, key: "blue",   name: "雾蓝方", shortName: "雾蓝", fill: "#4E7FB3", tileFill: "#A7C4E0", pieceFill: "#2F6199", soft: "#D5E5F4", stroke: "#2F5885", dark: "#214063", badgeBg: "#2A4F78" },
  { idx: 3, key: "green",  name: "梅紫方", shortName: "梅紫", fill: "#684682", tileFill: "#BEA8D1", pieceFill: "#583275", soft: "#E3D8EE", stroke: "#462A5C", dark: "#321C44", badgeBg: "#3F2554" }
] as const;

export interface BoardNode {
  id: string;
  group: "ring" | "home" | "goal" | "hangar" | "launch";
  colorIdx: ColorIdx;
  ringIndex?: number;
  runwayIdx?: number;
  hangarIdx?: number;
  shape: "bevel_tri" | "inner_trap" | "square" | "goal_tri" | "circle";
  polygon: Array<[number, number]> | null;
  anchor: { x: number; y: number };
  angle: number;
  isAirCross?: boolean;
  isSpecialTile?: boolean; // flight start, flight end, or home entry
}

export interface FlightShortcut {
  colorIdx: ColorIdx;
  startRelStep: number;
  endRelStep: number;
  startRing: number;
  endRing: number;
  startNodeId: string;
  endNodeId: string;
  crossColor: ColorIdx;
  crossHomeIndex: number;
  crossNodeId: string;
}

const M = 50;
const C = 60;

function toSvg(gx: number, gy: number): [number, number] {
  return [M + gx * C, M + gy * C];
}

function rotCW(gx: number, gy: number, times: number): [number, number] {
  let x = gx;
  let y = gy;
  for (let i = 0; i < times; i++) {
    const nx = 15 - y;
    const ny = x;
    x = nx;
    y = ny;
  }
  return [x, y];
}

function rotAngle(deg: number, times: number): number {
  let a = deg + times * 90;
  while (a > 180) a -= 360;
  while (a <= -180) a += 360;
  return a;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

interface Q0Def {
  poly: Array<[number, number]>;
  anchor: [number, number];
  angle: number;
  shape: "bevel_tri" | "inner_trap" | "square";
}

const Q0_RING: Q0Def[] = [
  { poly: [[4, 14], [5, 14], [5, 15]],           anchor: [4.707, 14.293], angle: -90,  shape: "bevel_tri" },
  { poly: [[4, 13], [5, 13], [5, 14], [4, 14]],  anchor: [4.5, 13.5],     angle: -90,  shape: "square" },
  { poly: [[4, 12], [5, 12], [5, 13], [4, 13]],  anchor: [4.5, 12.5],     angle: -90,  shape: "square" },
  { poly: [[4, 11], [5, 11], [5, 12], [4, 12]],  anchor: [4.5, 11.5],     angle: -135, shape: "square" },
  { poly: [[3, 10], [4, 10], [4, 11], [3, 11]],  anchor: [3.5, 10.5],     angle: 180,  shape: "square" },
  { poly: [[2, 10], [3, 10], [3, 11], [2, 11]],  anchor: [2.5, 10.5],     angle: 180,  shape: "square" },
  { poly: [[1, 10], [2, 10], [2, 11], [1, 11]],  anchor: [1.5, 10.5],     angle: 180,  shape: "square" },
  { poly: [[0, 10], [1, 10], [1, 11]],           anchor: [0.707, 10.293], angle: -90,  shape: "bevel_tri" },
  { poly: [[0, 9],  [1, 9],  [1, 10], [0, 10]],  anchor: [0.5, 9.5],      angle: -90,  shape: "square" },
  { poly: [[0, 8],  [1, 8],  [1, 9],  [0, 9]],   anchor: [0.5, 8.5],      angle: -90,  shape: "square" },
  { poly: [[0, 7],  [1, 7],  [1, 8],  [0, 8]],   anchor: [0.5, 7.5],      angle: -90,  shape: "square" },
  { poly: [[0, 6],  [1, 6],  [1, 7],  [0, 7]],   anchor: [0.5, 6.5],      angle: -90,  shape: "square" },
  { poly: [[0, 5],  [1, 5],  [1, 6],  [0, 6]],   anchor: [0.5, 5.5],      angle: -90,  shape: "square" }
];

export const INNER_CORNER_POLYGONS: Array<Array<[number, number]>> = [0, 1, 2, 3].map((q) =>
  ([[4, 10], [5, 10], [5, 11], [4, 11]] as Array<[number, number]>).map(([x, y]) =>
    toSvg(...rotCW(x, y, q))
  )
);

const SPECIAL_RING_SET = new Set<number>();
for (let c = 0; c < 4; c++) {
  SPECIAL_RING_SET.add((c * 13 + 17) % 52); // flight start
  SPECIAL_RING_SET.add((c * 13 + 29) % 52); // flight end
  SPECIAL_RING_SET.add((c * 13 + 49) % 52); // home entry
}

export const BOARD_NODES: Record<string, BoardNode> = {};
export const RING_NODE_IDS: string[] = [];
export const FLIGHT_SHORTCUTS: FlightShortcut[] = [];

for (let q = 0; q < 4; q++) {
  for (let k = 0; k < 13; k++) {
    const g = q * 13 + k;
    const id = `ring_${g}`;
    const base = Q0_RING[k];
    const colorIdx = ((g + 3) % 4) as ColorIdx;
    const poly = base.poly.map(([x, y]) => toSvg(...rotCW(x, y, q)));
    const anchor = toSvg(...rotCW(base.anchor[0], base.anchor[1], q));
    const angle = rotAngle(base.angle, q);

    BOARD_NODES[id] = {
      id,
      group: "ring",
      colorIdx,
      ringIndex: g,
      shape: base.shape,
      polygon: poly,
      anchor: { x: round1(anchor[0]), y: round1(anchor[1]) },
      angle,
      isSpecialTile: SPECIAL_RING_SET.has(g)
    };
    RING_NODE_IDS.push(id);
  }
}

for (let c = 0; c < 4; c++) {
  const colorIdx = c as ColorIdx;
  const startRing = (c * 13 + 17) % 52;
  const endRing = (c * 13 + 29) % 52;
  const crossColor = ((c + 2) % 4) as ColorIdx;
  FLIGHT_SHORTCUTS.push({
    colorIdx,
    startRelStep: 18,
    endRelStep: 30,
    startRing,
    endRing,
    startNodeId: `ring_${startRing}`,
    endNodeId: `ring_${endRing}`,
    crossColor,
    crossHomeIndex: 2,
    crossNodeId: `home_${crossColor}_2`
  });
}

// Home stretches (5 x 4 = 20) + Center Goals (4)
for (let c = 0; c < 4; c++) {
  const colorIdx = c as ColorIdx;
  for (let r = 0; r < 5; r++) {
    const id = `home_${c}_${r}`;
    const basePoly: Array<[number, number]> = [[7, 13 - r], [8, 13 - r], [8, 14 - r], [7, 14 - r]];
    const poly = basePoly.map(([x, y]) => toSvg(...rotCW(x, y, c)));
    const anchor = toSvg(...rotCW(7.5, 13.5 - r, c));
    BOARD_NODES[id] = {
      id,
      group: "home",
      colorIdx,
      runwayIdx: r,
      shape: "square",
      polygon: poly,
      anchor: { x: round1(anchor[0]), y: round1(anchor[1]) },
      angle: rotAngle(-90, c),
      isAirCross: r === 2
    };
  }

  const goalId = `goal_${c}`;
  const baseGoal: Array<[number, number]> = [[6, 9], [9, 9], [7.5, 7.5]];
  const gPoly = baseGoal.map(([x, y]) => toSvg(...rotCW(x, y, c)));
  const gAnchor = toSvg(...rotCW(7.5, 8.5, c));
  BOARD_NODES[goalId] = {
    id: goalId,
    group: "goal",
    colorIdx,
    shape: "goal_tri",
    polygon: gPoly,
    anchor: { x: round1(gAnchor[0]), y: round1(gAnchor[1]) },
    angle: rotAngle(-90, c)
  };
}

// Hangars (4 x 4 = 16) + Launch Pads (4)
const Q0_HANGAR_PADS: Array<[number, number]> = [
  [1.0, 12.5],
  [2.5, 12.5],
  [1.0, 14.0],
  [2.5, 14.0]
];

for (let c = 0; c < 4; c++) {
  const colorIdx = c as ColorIdx;
  Q0_HANGAR_PADS.forEach(([px, py], idx) => {
    const id = `hangar_${c}_${idx}`;
    const anchor = toSvg(...rotCW(px, py, c));
    BOARD_NODES[id] = {
      id,
      group: "hangar",
      colorIdx,
      hangarIdx: idx,
      shape: "circle",
      polygon: null,
      anchor: { x: round1(anchor[0]), y: round1(anchor[1]) },
      angle: rotAngle(-90, c)
    };
  });

  const launchId = `launch_${c}`;
  const lAnchor = toSvg(...rotCW(3.75, 14.55, c));
  const target = BOARD_NODES[`ring_${c * 13}`].anchor;
  const launchAngle = Math.round(
    (Math.atan2(target.y - lAnchor[1], target.x - lAnchor[0]) * 180) / Math.PI
  );
  BOARD_NODES[launchId] = {
    id: launchId,
    group: "launch",
    colorIdx,
    shape: "circle",
    polygon: null,
    anchor: { x: round1(lAnchor[0]), y: round1(lAnchor[1]) },
    angle: launchAngle
  };
}

export const ALL_BOARD_NODES: BoardNode[] = Object.values(BOARD_NODES);

export const HANGAR_BOX_BOUNDS: Array<{ x: number; y: number; width: number; height: number; colorIdx: ColorIdx }> =
  ([0, 1, 2, 3] as ColorIdx[]).map((c) => {
    const p1 = toSvg(...rotCW(0.25, 11.75, c));
    const p2 = toSvg(...rotCW(3.25, 14.75, c));
    return {
      x: Math.min(p1[0], p2[0]),
      y: Math.min(p1[1], p2[1]),
      width: Math.abs(p2[0] - p1[0]),
      height: Math.abs(p2[1] - p1[1]),
      colorIdx: c
    };
  });

/**
 * Convert a color's relative step (1..50) to outer ring index (0..51).
 */
export function relStepToRingIndex(colorIdx: ColorIdx, relStep: number): number {
  return (colorIdx * 13 + (relStep - 1)) % 52;
}

/**
 * Inverse mapping: ringIndex (0..51) -> relStep (1..50) for a given color.
 * Returns null if that ring cell is among the 2 cells past the color's home entrance.
 */
export function ringIndexToRelStep(colorIdx: ColorIdx, ringIndex: number): number | null {
  const diff = (ringIndex - colorIdx * 13 + 52) % 52;
  const rel = diff + 1;
  return rel <= 50 ? rel : null;
}

/**
 * All 50 valid outer ring indices for a given color (excludes the 2 cells past home entrance).
 */
export function getValidRingIndicesForColor(colorIdx: ColorIdx): number[] {
  const out: number[] = [];
  for (let rel = 1; rel <= 50; rel++) {
    out.push(relStepToRingIndex(colorIdx, rel));
  }
  return out;
}

export function relStepToNodeId(colorIdx: ColorIdx, pieceIndex: number, relStep: number): string {
  if (relStep <= -1) return `hangar_${colorIdx}_${pieceIndex}`;
  if (relStep === 0) return `launch_${colorIdx}`;
  if (relStep >= 1 && relStep <= 50) return `ring_${relStepToRingIndex(colorIdx, relStep)}`;
  if (relStep >= 51 && relStep <= 55) return `home_${colorIdx}_${relStep - 51}`;
  return `goal_${colorIdx}`;
}

export function getPieceNodeId(piece: Pick<Piece, "colorIdx" | "pieceIndex" | "relStep">): string {
  return relStepToNodeId(piece.colorIdx, piece.pieceIndex, piece.relStep);
}

export function getFlightShortcut(colorIdx: ColorIdx): FlightShortcut {
  return FLIGHT_SHORTCUTS[colorIdx];
}

export function isOwnColorRingStep(relStep: number): boolean {
  return relStep >= 1 && relStep <= 50 && relStep % 4 === 2;
}

export function isSpecialRingIndex(ringIndex: number): boolean {
  return SPECIAL_RING_SET.has(ringIndex);
}

export function getGridCenterPolygon(): string {
  return [
    [6, 6],
    [9, 6],
    [9, 9],
    [6, 9]
  ]
    .map(([x, y]) => toSvg(x, y).join(","))
    .join(" ");
}

export function formatNodeLabel(nodeId: string): string {
  if (!nodeId) return "-";
  if (nodeId.startsWith("hangar_")) return "机库";
  if (nodeId.startsWith("launch_")) return "起飞坪";
  if (nodeId.startsWith("goal_")) return "终点";
  if (nodeId.startsWith("ring_")) {
    const idx = Number(nodeId.slice(5));
    return Number.isFinite(idx) ? `外环 ${idx + 1}` : nodeId;
  }
  if (nodeId.startsWith("home_")) {
    const parts = nodeId.split("_");
    const c = Number(parts[1]);
    const r = Number(parts[2]);
    if (Number.isFinite(c) && Number.isFinite(r) && COLOR_METAS[c]) {
      return `${COLOR_METAS[c].shortName}跑道 ${r + 1}`;
    }
  }
  return nodeId;
}
