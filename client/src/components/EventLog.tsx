import React, { useEffect, useRef } from "react";
import {
  Dices,
  Crosshair,
  Wind,
  Trophy,
  SlidersHorizontal,
  Info,
  ScrollText
} from "lucide-react";
import { COLOR_METAS } from "@shared/board";
import type { LogEntry } from "@shared/types";

interface EventLogProps {
  logs: LogEntry[];
  className?: string;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function LogIcon({ kind }: { kind?: LogEntry["kind"] }) {
  switch (kind) {
    case "dice":
      return <Dices size={13} />;
    case "capture":
      return <Crosshair size={13} />;
    case "tornado":
      return <Wind size={13} />;
    case "win":
      return <Trophy size={13} />;
    case "rule":
      return <SlidersHorizontal size={13} />;
    default:
      return <Info size={13} />;
  }
}

export const EventLog: React.FC<EventLogProps> = React.memo(({ logs, className }) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const lastLogId = logs.length > 0 ? logs[logs.length - 1].id : "";

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // Scroll to bottom when new entries arrive if user is near the bottom
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distFromBottom < 120 || logs.length <= 12) {
      el.scrollTop = el.scrollHeight;
    }
  }, [logs.length, lastLogId]);

  return (
    <section className={`panel event-log ${className ?? ""}`} aria-label="对局记录">
      <div className="panel-header">
        <span className="panel-title">
          <ScrollText size={15} />
          对局日志
        </span>
        <span className="panel-meta">{logs.length} 条</span>
      </div>
      <div className="event-log-list" ref={scrollRef}>
        {logs.length === 0 ? (
          <div className="event-log-empty">暂无战报，等待开局...</div>
        ) : (
          logs.map((entry) => {
            const meta =
              entry.colorIdx !== undefined ? COLOR_METAS[entry.colorIdx] : null;
            return (
              <div
                key={entry.id}
                className={`log-item log-kind-${entry.kind ?? "info"}`}
                style={
                  meta
                    ? ({ "--log-accent": meta.fill } as React.CSSProperties)
                    : undefined
                }
              >
                <span className="log-icon" aria-hidden="true">
                  <LogIcon kind={entry.kind} />
                </span>
                <div className="log-body">
                  <span className="log-text">
                    {meta && (
                      <span
                        className="log-color-dot"
                        style={{ background: meta.fill }}
                        title={meta.name}
                      />
                    )}
                    {entry.text}
                  </span>
                  <span className="log-time">{formatTime(entry.timestamp)}</span>
                </div>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
});
