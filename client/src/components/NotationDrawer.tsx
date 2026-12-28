import React, { useMemo, useState } from "react";
import { BookOpen, Copy, Check, Download, FileJson, X } from "lucide-react";
import { COLOR_METAS } from "@shared/board";
import type { ColorIdx, NotationEntry, TableState } from "@shared/types";

interface NotationDrawerProps {
  open: boolean;
  state: TableState;
  onClose: () => void;
}

function formatDateTime(ts: number | null): string {
  if (!ts) return "未开局";
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatTimeShort(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatFileStamp(ts: number | null): string {
  const d = new Date(ts ?? Date.now());
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function triggerDownload(content: string, filename: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function buildNotationTxt(state: TableState): string {
  const lines: string[] = [];
  lines.push("传统飞行棋 · 对局棋谱");
  lines.push("========================================");
  lines.push(`开局时间：${formatDateTime(state.gameStartedAt)}`);
  lines.push(`导出时间：${formatDateTime(Date.now())}`);
  lines.push(`当前状态：${state.phase === "finished" ? "已结束" : state.phase === "playing" ? "进行中" : "备战中"}`);
  lines.push(`总步数：${state.notation.length}`);
  lines.push(
    `规则概要：起飞[${state.rules.takeoffRolls.join(",")}] / 胜出${state.rules.piecesToWin}架 / ${
      state.rules.winEndMode === "play_until_last" ? "继续决出剩余名次" : "首名获胜即结束"
    } / 龙卷风${state.rules.tornado.enabled ? "开" : "关"}`
  );

  const activeSeats = state.seats.filter((s) => s.mode !== "empty");
  if (activeSeats.length > 0) {
    const seatDesc = activeSeats
      .map((s) => `${COLOR_METAS[s.colorIdx].name}(${s.mode === "ai" ? "AI" : s.ownerName || "玩家"})`)
      .join("、");
    lines.push(`参战阵营：${seatDesc}`);
  }

  if (state.rankings.length > 0) {
    const rankDesc = state.rankings
      .map((c, idx) => `第${idx + 1}名 ${COLOR_METAS[c].name}`)
      .join(" / ");
    lines.push(`名次：${rankDesc}`);
  }

  lines.push("");
  lines.push("逐手记录：");
  lines.push("----------------------------------------");
  if (state.notation.length === 0) {
    lines.push("（暂无棋谱记录）");
  } else {
    for (const entry of state.notation) {
      lines.push(`[${formatTimeShort(entry.timestamp)}] ${entry.summary}`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

function buildNotationJson(state: TableState): string {
  const payload = {
    game: "aeroplane-chess",
    exportedAt: new Date().toISOString(),
    gameStartedAt: state.gameStartedAt ? new Date(state.gameStartedAt).toISOString() : null,
    phase: state.phase,
    roundNumber: state.roundNumber,
    winnerColor: state.winnerColor,
    rankings: state.rankings.map((c, idx) => ({
      rank: idx + 1,
      colorIdx: c,
      colorName: COLOR_METAS[c].name
    })),
    seats: state.seats
      .filter((s) => s.mode !== "empty")
      .map((s) => ({
        colorIdx: s.colorIdx,
        colorName: COLOR_METAS[s.colorIdx].name,
        mode: s.mode,
        ownerName: s.mode === "ai" ? "电脑 AI" : s.ownerName || "玩家"
      })),
    rules: state.rules,
    notation: state.notation
  };
  return JSON.stringify(payload, null, 2);
}

export const NotationDrawer: React.FC<NotationDrawerProps> = ({
  open,
  state,
  onClose
}) => {
  const [filterColor, setFilterColor] = useState<ColorIdx | "all">("all");
  const [copied, setCopied] = useState(false);

  const activeColors = useMemo(
    () => state.seats.filter((s) => s.mode !== "empty").map((s) => s.colorIdx),
    [state.seats]
  );

  const filteredEntries = useMemo<NotationEntry[]>(() => {
    if (filterColor === "all") return state.notation;
    return state.notation.filter((e) => e.colorIdx === filterColor);
  }, [state.notation, filterColor]);

  const diceCounts = useMemo(() => {
    const arr = [0, 0, 0, 0, 0, 0];
    for (const e of filteredEntries) {
      if (e.dice >= 1 && e.dice <= 6) {
        arr[e.dice - 1] += 1;
      }
    }
    return arr;
  }, [filteredEntries]);

  if (!open) return null;

  const stamp = formatFileStamp(state.gameStartedAt);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(buildNotationTxt(state));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback ignored if clipboard denied
    }
  };

  const handleDownloadTxt = () => {
    triggerDownload(
      buildNotationTxt(state),
      `aeroplane-chess-notation-${stamp}.txt`,
      "text/plain;charset=utf-8"
    );
  };

  const handleDownloadJson = () => {
    triggerDownload(
      buildNotationJson(state),
      `aeroplane-chess-notation-${stamp}.json`,
      "application/json;charset=utf-8"
    );
  };

  return (
    <>
      <div
        className="drawer-backdrop notation-backdrop"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside className="rules-drawer notation-drawer" aria-label="对局棋谱">
        <div className="drawer-header">
          <div className="drawer-title-group">
            <BookOpen size={18} />
            <h2>对局棋谱</h2>
            <span className="readonly-chip">共 {state.notation.length} 步</span>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="关闭棋谱面板"
          >
            <X size={18} />
          </button>
        </div>

        <div className="drawer-body notation-body">
          {/* Match summary */}
          <div className="notation-meta-card">
            <div className="notation-meta-row">
              <span>开局：{formatDateTime(state.gameStartedAt)}</span>
              <span>回合：第 {state.roundNumber} 轮</span>
            </div>
            <div className="notation-meta-row">
              <span>
                规则：起飞 [{state.rules.takeoffRolls.join(",")}] · {state.rules.piecesToWin} 架胜 ·{" "}
                {state.rules.tornado.enabled ? "龙卷风开" : "龙卷风关"}
              </span>
            </div>
            {state.rankings.length > 0 && (
              <div className="notation-meta-rankings">
                {state.rankings.map((c, idx) => (
                  <span key={c} className="notation-rank-chip">
                    <i style={{ background: COLOR_METAS[c].fill }} />
                    第{idx + 1} {COLOR_METAS[c].shortName}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Export toolbar */}
          <div className="notation-export-bar">
            <button
              type="button"
              className="btn-xs btn-secondary"
              onClick={handleCopy}
              disabled={state.notation.length === 0}
            >
              {copied ? <Check size={13} /> : <Copy size={13} />}
              {copied ? "已复制" : "复制文本"}
            </button>
            <button
              type="button"
              className="btn-xs btn-primary"
              onClick={handleDownloadTxt}
              disabled={state.notation.length === 0}
            >
              <Download size={13} />
              下载 TXT
            </button>
            <button
              type="button"
              className="btn-xs btn-secondary"
              onClick={handleDownloadJson}
              disabled={state.notation.length === 0}
            >
              <FileJson size={13} />
              下载 JSON
            </button>
          </div>

          {/* Faction filter */}
          <div className="notation-filter-bar" role="group" aria-label="按阵营筛选">
            <button
              type="button"
              className={`pill-btn ${filterColor === "all" ? "active" : ""}`}
              onClick={() => setFilterColor("all")}
            >
              全部 ({state.notation.length})
            </button>
            {activeColors.map((c) => {
              const cnt = state.notation.filter((e) => e.colorIdx === c).length;
              return (
                <button
                  key={c}
                  type="button"
                  className={`pill-btn ${filterColor === c ? "active" : ""}`}
                  onClick={() => setFilterColor(c)}
                >
                  <i className="nf-dot" style={{ background: COLOR_METAS[c].fill }} />
                  {COLOR_METAS[c].shortName} ({cnt})
                </button>
              );
            })}
          </div>

          {/* Dice distribution summary */}
          <div className="notation-dice-stats" aria-label="骰子点数分布">
            {diceCounts.map((count, i) => (
              <div key={i} className="notation-dice-stat">
                <span className="nds-face">{i + 1}</span>
                <strong>{count}</strong>
              </div>
            ))}
          </div>

          {/* Notation entries */}
          <div className="notation-list">
            {filteredEntries.length === 0 ? (
              <div className="event-log-empty">
                {state.notation.length === 0
                  ? "本局暂无棋谱记录，掷骰走子后将自动生成。"
                  : "该阵营暂无棋谱记录。"}
              </div>
            ) : (
              filteredEntries.map((entry) => {
                const meta = COLOR_METAS[entry.colorIdx];
                return (
                  <div
                    key={entry.seq}
                    className="notation-row"
                    style={{ "--nr-accent": meta.fill } as React.CSSProperties}
                  >
                    <div className="notation-row-head">
                      <span className="nr-seq">#{entry.seq}</span>
                      <span className="nr-round">R{entry.round}</span>
                      <span className="nr-actor">
                        <i style={{ background: meta.fill }} />
                        <strong>{meta.shortName}</strong>
                        <small>{entry.actorName}</small>
                      </span>
                      <span className="notation-dice-pill">掷 {entry.dice}</span>
                      <span className="nr-time">{formatTimeShort(entry.timestamp)}</span>
                    </div>
                    <div className="notation-row-body">
                      {entry.action === "no_move" ? (
                        <span className="nr-muted">无可行棋子</span>
                      ) : entry.action === "three_six_penalty" ? (
                        <span>
                          连续 3 个 6 触发惩罚
                          {entry.pieceLabel !== "-" ? `（${entry.pieceLabel} → ${entry.toLabel}）` : ""}
                        </span>
                      ) : (
                        <span>
                          <strong>{entry.pieceLabel}</strong> {entry.fromLabel} → {entry.toLabel}
                        </span>
                      )}
                      {entry.tags.length > 0 && (
                        <span className="notation-tags">
                          {entry.tags.map((tag, idx) => (
                            <em key={`${tag}-${idx}`}>{tag}</em>
                          ))}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </aside>
    </>
  );
};
