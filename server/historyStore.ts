import fs from "node:fs";
import path from "node:path";
import { COLOR_METAS } from "../shared/board.js";
import type { MatchHistoryRecord, MatchHistorySummary } from "../shared/types.js";

const HISTORY_PATH = path.resolve(process.cwd(), "data", "match-history.json");
const MAX_HISTORY_RECORDS = 200;

export function toHistorySummary(rec: MatchHistoryRecord): MatchHistorySummary {
  return {
    matchId: rec.matchId,
    startedAt: rec.startedAt,
    endedAt: rec.endedAt,
    endReason: rec.endReason,
    totalRounds: rec.totalRounds,
    totalSteps: rec.totalSteps,
    winnerColor: rec.winnerColor,
    rankings: [...rec.rankings],
    seats: rec.seats.map((s) => ({ ...s }))
  };
}

export function loadMatchHistory(): MatchHistoryRecord[] {
  try {
    if (!fs.existsSync(HISTORY_PATH)) return [];
    const raw = fs.readFileSync(HISTORY_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is MatchHistoryRecord => {
        return Boolean(
          item &&
            typeof item.matchId === "string" &&
            typeof item.startedAt === "number" &&
            Array.isArray(item.notation)
        );
      })
      .slice(0, MAX_HISTORY_RECORDS);
  } catch {
    return [];
  }
}

export function saveMatchHistory(records: MatchHistoryRecord[]): void {
  const dir = path.dirname(HISTORY_PATH);
  fs.mkdirSync(dir, { recursive: true });
  const trimmed = records.slice(0, MAX_HISTORY_RECORDS);
  const tmpPath = `${HISTORY_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(trimmed, null, 2), "utf-8");
  fs.renameSync(tmpPath, HISTORY_PATH);
}

function formatDateTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatTimeShort(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatMatchRecordTxt(rec: MatchHistoryRecord): string {
  const lines: string[] = [];
  const endLabel = rec.endReason === "completed" ? "已完赛" : "中途重开";
  lines.push(`传统飞行棋 · 对局棋谱 (${rec.matchId})`);
  lines.push("========================================");
  lines.push(`开局时间：${formatDateTime(rec.startedAt)}`);
  lines.push(`结束时间：${formatDateTime(rec.endedAt)} (${endLabel})`);
  lines.push(`总回合：${rec.totalRounds}  |  总步数：${rec.totalSteps}`);
  lines.push(
    `规则概要：起飞[${rec.rules.takeoffRolls.join(",")}] / 胜出${rec.rules.piecesToWin}架 / ${
      rec.rules.winEndMode === "play_until_last" ? "继续决出剩余名次" : "首名获胜即结束"
    } / 龙卷风${rec.rules.tornado.enabled ? "开" : "关"}`
  );
  if (rec.seats.length > 0) {
    lines.push(
      `参战阵营：${rec.seats.map((s) => `${COLOR_METAS[s.colorIdx].name}(${s.ownerName})`).join("、")}`
    );
  }
  if (rec.rankings.length > 0) {
    lines.push(
      `名次：${rec.rankings.map((c, idx) => `第${idx + 1}名 ${COLOR_METAS[c].name}`).join(" / ")}`
    );
  }
  lines.push("");
  lines.push("逐手记录：");
  lines.push("----------------------------------------");
  if (rec.notation.length === 0) {
    lines.push("（无棋谱记录）");
  } else {
    for (const entry of rec.notation) {
      lines.push(`[${formatTimeShort(entry.timestamp)}] ${entry.summary}`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

export function formatAllHistoryTxt(records: MatchHistoryRecord[]): string {
  const lines: string[] = [];
  lines.push("传统飞行棋 · 全部历史棋谱导出");
  lines.push(`导出时间：${formatDateTime(Date.now())}`);
  lines.push(`对局总数：${records.length}`);
  lines.push("########################################");
  lines.push("");
  if (records.length === 0) {
    lines.push("（暂无历史对局棋谱）");
  } else {
    records.forEach((rec, idx) => {
      lines.push(`>>> 第 ${idx + 1} 场（最新优先）<<<`);
      lines.push(formatMatchRecordTxt(rec));
      lines.push("");
    });
  }
  return lines.join("\n");
}
