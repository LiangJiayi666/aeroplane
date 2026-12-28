import React, { useMemo, useState } from "react";
import {
  BookOpen,
  Copy,
  Check,
  Download,
  FileJson,
  X,
  History,
  ArrowLeft,
  Loader2,
  ChevronDown,
  ChevronRight
} from "lucide-react";
import { COLOR_METAS } from "@shared/board";
import {
  formatAiStyleName,
  formatRulesFullTxtLines,
  formatSeatSummaryText,
  getRulesDetailSections
} from "@shared/rulesFormat";
import type {
  ColorIdx,
  MatchHistoryRecord,
  MatchSeatSummary,
  NotationEntry,
  RulesConfig,
  TableState
} from "@shared/types";

interface NotationDrawerProps {
  open: boolean;
  state: TableState;
  onClose: () => void;
}

interface ViewableMatch {
  title: string;
  fileStamp: string;
  startedAt: number | null;
  endedAt: number | null;
  statusLabel: string;
  roundNumber: number;
  winnerColor: ColorIdx | null;
  rankings: ColorIdx[];
  seats: MatchSeatSummary[];
  rules: RulesConfig;
  notation: NotationEntry[];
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

function buildMatchTxt(match: ViewableMatch): string {
  const lines: string[] = [];
  lines.push(`传统飞行棋 · 对局棋谱 (${match.title})`);
  lines.push("========================================");
  lines.push(`开局时间：${formatDateTime(match.startedAt)}`);
  if (match.endedAt) lines.push(`结束时间：${formatDateTime(match.endedAt)}`);
  lines.push(`状态：${match.statusLabel}  |  回合：第 ${match.roundNumber} 轮  |  总步数：${match.notation.length}`);
  if (match.seats.length > 0) {
    lines.push(
      `参战阵营：${match.seats.map((s) => formatSeatSummaryText(s)).join("、")}`
    );
  }
  if (match.rankings.length > 0) {
    lines.push(
      `名次：${match.rankings.map((c, idx) => `第${idx + 1}名 ${COLOR_METAS[c].name}`).join(" / ")}`
    );
  }
  lines.push("完整规则参数：");
  lines.push(...formatRulesFullTxtLines(match.rules));
  lines.push("");
  lines.push("逐手记录：");
  lines.push("----------------------------------------");
  if (match.notation.length === 0) {
    lines.push("（暂无棋谱记录）");
  } else {
    for (const entry of match.notation) {
      lines.push(`[${formatTimeShort(entry.timestamp)}] ${entry.summary}`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

function buildMatchJson(match: ViewableMatch): string {
  return JSON.stringify(
    {
      game: "aeroplane-chess",
      title: match.title,
      exportedAt: new Date().toISOString(),
      gameStartedAt: match.startedAt ? new Date(match.startedAt).toISOString() : null,
      gameEndedAt: match.endedAt ? new Date(match.endedAt).toISOString() : null,
      status: match.statusLabel,
      roundNumber: match.roundNumber,
      winnerColor: match.winnerColor,
      rankings: match.rankings.map((c, idx) => ({
        rank: idx + 1,
        colorIdx: c,
        colorName: COLOR_METAS[c].name
      })),
      seats: match.seats.map((s) => ({
        colorIdx: s.colorIdx,
        colorName: COLOR_METAS[s.colorIdx].name,
        mode: s.mode,
        ownerName: s.ownerName,
        aiStrength: s.aiStrength ?? 100,
        aiStyle: s.aiStyle ?? "balanced"
      })),
      rules: match.rules,
      notation: match.notation
    },
    null,
    2
  );
}

const NotationDetailView: React.FC<{
  match: ViewableMatch;
  backLabel?: string;
  onBack?: () => void;
}> = ({ match, backLabel, onBack }) => {
  const [filterColor, setFilterColor] = useState<ColorIdx | "all">("all");
  const [copied, setCopied] = useState(false);
  const [paramsOpen, setParamsOpen] = useState(false);

  const ruleSections = useMemo(
    () => getRulesDetailSections(match.rules),
    [match.rules]
  );

  const filteredEntries = useMemo<NotationEntry[]>(() => {
    if (filterColor === "all") return match.notation;
    return match.notation.filter((e) => e.colorIdx === filterColor);
  }, [match.notation, filterColor]);

  const diceCounts = useMemo(() => {
    const arr = [0, 0, 0, 0, 0, 0];
    for (const e of filteredEntries) {
      if (e.dice >= 1 && e.dice <= 6) {
        arr[e.dice - 1] += 1;
      }
    }
    return arr;
  }, [filteredEntries]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(buildMatchTxt(match));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be unavailable in non-HTTPS contexts
    }
  };

  return (
    <>
      {onBack && (
        <div className="history-back-row">
          <button type="button" className="btn-xs btn-ghost" onClick={onBack}>
            <ArrowLeft size={13} />
            {backLabel ?? "返回历史列表"}
          </button>
          <span className="history-detail-title">{match.title}</span>
        </div>
      )}

      <div className="notation-meta-card">
        <div className="notation-meta-row">
          <span>开局：{formatDateTime(match.startedAt)}</span>
          <span>
            {match.statusLabel} · 第 {match.roundNumber} 轮
          </span>
        </div>
        <div className="notation-meta-row">
          <span>
            规则：起飞 [{match.rules.takeoffRolls.join(",")}] · {match.rules.piecesToWin} 架胜 ·{" "}
            {match.rules.tornado.enabled ? "龙卷风开" : "龙卷风关"}
          </span>
        </div>
        {match.rankings.length > 0 && (
          <div className="notation-meta-rankings">
            {match.rankings.map((c, idx) => (
              <span key={c} className="notation-rank-chip">
                <i style={{ background: COLOR_METAS[c].fill }} />
                第{idx + 1} {COLOR_METAS[c].shortName}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="notation-params-card">
        <button
          type="button"
          className="notation-params-toggle"
          aria-expanded={paramsOpen}
          onClick={() => setParamsOpen((v) => !v)}
        >
          <span>查看本局完整参数</span>
          {paramsOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        </button>
        {paramsOpen && (
          <div className="notation-params-body">
            {match.seats.length > 0 && (
              <div className="notation-param-group">
                <div className="notation-param-group-title">参战席位与 AI 配置</div>
                <div className="notation-param-grid">
                  {match.seats.map((s) => {
                    const strength = s.aiStrength ?? 100;
                    const styleName = formatAiStyleName(s.aiStyle);
                    return (
                      <div key={s.colorIdx} className="notation-param-item">
                        <span className="npi-label">
                          <i
                            className="nf-dot"
                            style={{ background: COLOR_METAS[s.colorIdx].fill }}
                          />
                          {COLOR_METAS[s.colorIdx].shortName} · {s.ownerName}
                        </span>
                        <strong>
                          {s.mode === "ai"
                            ? `大师 ${strength}% / ${styleName}`
                            : `托管 大师 ${strength}% / ${styleName}`}
                        </strong>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
            {ruleSections.map((section) => (
              <div key={section.title} className="notation-param-group">
                <div className="notation-param-group-title">{section.title}</div>
                <div className="notation-param-grid">
                  {section.items.map((item) => (
                    <div key={item.label} className="notation-param-item">
                      <span className="npi-label">{item.label}</span>
                      <strong>{item.value}</strong>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="notation-export-bar">
        <button
          type="button"
          className="btn-xs btn-secondary"
          onClick={handleCopy}
          disabled={match.notation.length === 0}
        >
          {copied ? <Check size={13} /> : <Copy size={13} />}
          {copied ? "已复制" : "复制文本"}
        </button>
        <button
          type="button"
          className="btn-xs btn-primary"
          onClick={() =>
            triggerDownload(
              buildMatchTxt(match),
              `aeroplane-chess-${match.fileStamp}.txt`,
              "text/plain;charset=utf-8"
            )
          }
          disabled={match.notation.length === 0}
        >
          <Download size={13} />
          下载 TXT
        </button>
        <button
          type="button"
          className="btn-xs btn-secondary"
          onClick={() =>
            triggerDownload(
              buildMatchJson(match),
              `aeroplane-chess-${match.fileStamp}.json`,
              "application/json;charset=utf-8"
            )
          }
          disabled={match.notation.length === 0}
        >
          <FileJson size={13} />
          下载 JSON
        </button>
      </div>

      <div className="notation-filter-bar" role="group" aria-label="按阵营筛选">
        <button
          type="button"
          className={`pill-btn ${filterColor === "all" ? "active" : ""}`}
          onClick={() => setFilterColor("all")}
        >
          全部 ({match.notation.length})
        </button>
        {match.seats.map((s) => {
          const cnt = match.notation.filter((e) => e.colorIdx === s.colorIdx).length;
          return (
            <button
              key={s.colorIdx}
              type="button"
              className={`pill-btn ${filterColor === s.colorIdx ? "active" : ""}`}
              onClick={() => setFilterColor(s.colorIdx)}
            >
              <i className="nf-dot" style={{ background: COLOR_METAS[s.colorIdx].fill }} />
              {COLOR_METAS[s.colorIdx].shortName} ({cnt})
            </button>
          );
        })}
      </div>

      <div className="notation-dice-stats" aria-label="骰子点数分布">
        {diceCounts.map((count, i) => (
          <div key={i} className="notation-dice-stat">
            <span className="nds-face">{i + 1}</span>
            <strong>{count}</strong>
          </div>
        ))}
      </div>

      <div className="notation-list">
        {filteredEntries.length === 0 ? (
          <div className="event-log-empty">
            {match.notation.length === 0
              ? "暂无棋谱记录，掷骰走子后将自动生成。"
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
    </>
  );
};

export const NotationDrawer: React.FC<NotationDrawerProps> = ({
  open,
  state,
  onClose
}) => {
  const [tab, setTab] = useState<"current" | "history">("current");
  const [selectedRecord, setSelectedRecord] = useState<MatchHistoryRecord | null>(null);
  const [loadingMatchId, setLoadingMatchId] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const currentMatch = useMemo<ViewableMatch>(
    () => ({
      title: "本局",
      fileStamp: `notation-${formatFileStamp(state.gameStartedAt)}`,
      startedAt: state.gameStartedAt,
      endedAt: null,
      statusLabel:
        state.phase === "finished" ? "已结束" : state.phase === "playing" ? "进行中" : "备战中",
      roundNumber: state.roundNumber,
      winnerColor: state.winnerColor,
      rankings: state.rankings,
      seats: state.seats
        .filter((s) => s.mode !== "empty")
        .map((s) => ({
          colorIdx: s.colorIdx,
          mode: s.mode,
          ownerName: s.mode === "ai" ? "电脑 AI" : s.ownerName || "玩家",
          aiStrength: s.aiStrength ?? 100,
          aiStyle: s.aiStyle ?? "balanced"
        })),
      rules: state.rules,
      notation: state.notation
    }),
    [state]
  );

  const selectedViewable = useMemo<ViewableMatch | null>(() => {
    if (!selectedRecord) return null;
    return {
      title: formatDateTime(selectedRecord.startedAt),
      fileStamp: `history-${formatFileStamp(selectedRecord.startedAt)}`,
      startedAt: selectedRecord.startedAt,
      endedAt: selectedRecord.endedAt,
      statusLabel: selectedRecord.endReason === "completed" ? "已完赛" : "中途重开",
      roundNumber: selectedRecord.totalRounds,
      winnerColor: selectedRecord.winnerColor,
      rankings: selectedRecord.rankings,
      seats: selectedRecord.seats.map((s) => ({
        colorIdx: s.colorIdx,
        mode: s.mode,
        ownerName: s.ownerName,
        aiStrength: s.aiStrength ?? 100,
        aiStyle: s.aiStyle ?? "balanced"
      })),
      rules: selectedRecord.rules,
      notation: selectedRecord.notation
    };
  }, [selectedRecord]);

  if (!open) return null;

  const openHistoryMatch = async (matchId: string) => {
    setLoadingMatchId(matchId);
    setHistoryError(null);
    try {
      const res = await fetch(`/api/history/${encodeURIComponent(matchId)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as MatchHistoryRecord;
      setSelectedRecord(data);
    } catch {
      setHistoryError("加载该局棋谱失败，请稍后重试。");
    } finally {
      setLoadingMatchId(null);
    }
  };

  const hasAnyHistory = state.matchHistory.length > 0 || state.notation.length > 0;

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
            <span className="readonly-chip">
              {tab === "current"
                ? `本局 ${state.notation.length} 步`
                : `历史 ${state.matchHistory.length} 局`}
            </span>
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
          {/* Top Tabs: Current vs All History */}
          <div className="segmented-row notation-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "current"}
              className={`seg-btn ${tab === "current" ? "active" : ""}`}
              onClick={() => setTab("current")}
            >
              <BookOpen size={13} />
              本局棋谱 ({state.notation.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "history"}
              className={`seg-btn ${tab === "history" ? "active" : ""}`}
              onClick={() => {
                setTab("history");
                setHistoryError(null);
              }}
            >
              <History size={13} />
              历史对局 ({state.matchHistory.length})
            </button>
          </div>

          {tab === "current" ? (
            <NotationDetailView key="current" match={currentMatch} />
          ) : selectedViewable ? (
            <NotationDetailView
              key={selectedRecord?.matchId}
              match={selectedViewable}
              onBack={() => setSelectedRecord(null)}
            />
          ) : (
            <>
              <div className="history-export-all">
                <a
                  className={`btn-xs btn-primary ${!hasAnyHistory ? "is-disabled-link" : ""}`}
                  href={hasAnyHistory ? "/api/history/export?format=txt" : undefined}
                  download="aeroplane-chess-all-history.txt"
                >
                  <Download size={13} />
                  下载全部历史 TXT
                </a>
                <a
                  className={`btn-xs btn-secondary ${!hasAnyHistory ? "is-disabled-link" : ""}`}
                  href={hasAnyHistory ? "/api/history/export?format=json" : undefined}
                  download="aeroplane-chess-all-history.json"
                >
                  <FileJson size={13} />
                  下载全部历史 JSON
                </a>
              </div>

              {historyError && (
                <div className="readonly-banner">{historyError}</div>
              )}

              <div className="history-list">
                {state.matchHistory.length === 0 ? (
                  <div className="event-log-empty">
                    暂无已归档的历史对局；每局完赛或中途重开时会自动保存至此（重启服务器也不丢）。
                  </div>
                ) : (
                  state.matchHistory.map((item) => {
                    const winnerMeta =
                      item.winnerColor !== null ? COLOR_METAS[item.winnerColor] : null;
                    const isLoading = loadingMatchId === item.matchId;
                    return (
                      <button
                        key={item.matchId}
                        type="button"
                        className="history-card"
                        onClick={() => void openHistoryMatch(item.matchId)}
                        disabled={isLoading}
                      >
                        <div className="history-card-top">
                          <span className="history-card-time">
                            {formatDateTime(item.startedAt)}
                          </span>
                          <span
                            className={`seat-tag ${
                              item.endReason === "completed" ? "tag-rank" : "tag-autoplay"
                            }`}
                          >
                            {item.endReason === "completed" ? "已完赛" : "中途重开"}
                          </span>
                        </div>
                        <div className="history-card-meta">
                          <span>
                            {winnerMeta ? (
                              <>
                                冠军 <i style={{ background: winnerMeta.fill }} />
                                <strong>{winnerMeta.shortName}</strong>
                              </>
                            ) : (
                              "未决出冠军"
                            )}
                          </span>
                          <span>
                            {item.totalRounds} 轮 · {item.totalSteps} 步
                          </span>
                          {isLoading && <Loader2 size={13} className="spin-icon" />}
                        </div>
                        <div className="history-card-seats">
                          {item.seats.map((s) => {
                            const strength = s.aiStrength ?? 100;
                            const styleName = formatAiStyleName(s.aiStyle);
                            const aiBadge =
                              s.mode === "ai"
                                ? `AI ${strength}%·${styleName}`
                                : `托管${strength}%·${styleName}`;
                            return (
                              <span
                                key={s.colorIdx}
                                className="notation-rank-chip"
                                title={formatSeatSummaryText(s)}
                              >
                                <i style={{ background: COLOR_METAS[s.colorIdx].fill }} />
                                {COLOR_METAS[s.colorIdx].shortName}·
                                {s.mode === "ai" ? aiBadge : `${s.ownerName} (${aiBadge})`}
                              </span>
                            );
                          })}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </>
          )}
        </div>
      </aside>
    </>
  );
};
