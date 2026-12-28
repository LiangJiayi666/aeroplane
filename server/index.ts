import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import { Server as SocketIOServer } from "socket.io";
import { GameTable } from "./gameTable.js";
import { formatAllHistoryTxt } from "./historyStore.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const HOST = process.env.HOST ?? "127.0.0.1";
const PORT = Number(process.env.PORT ?? 3000);

function resolveDistClient(): string {
  const fromBuild = path.resolve(__dirname, "..", "..", "dist-client");
  if (fs.existsSync(fromBuild)) return fromBuild;
  return path.resolve(process.cwd(), "dist-client");
}

const app = Fastify({ logger: true });

const distClient = resolveDistClient();
const hasDistClient = fs.existsSync(distClient);

if (hasDistClient) {
  await app.register(fastifyStatic, {
    root: distClient,
    prefix: "/"
  });
}

let table: GameTable;

app.get("/api/health", async () => {
  return table.getHealth();
});

app.get("/api/history", async () => {
  return { matches: table.getMatchHistorySummaries() };
});

app.get("/api/history/export", async (request, reply) => {
  const query = (request.query ?? {}) as { format?: unknown };
  const format = query.format === "txt" ? "txt" : "json";
  const records = table.getAllMatchHistoryRecords(true);
  if (format === "txt") {
    reply
      .header("Content-Type", "text/plain; charset=utf-8")
      .header("Content-Disposition", 'attachment; filename="aeroplane-chess-all-history.txt"')
      .send(formatAllHistoryTxt(records));
    return;
  }
  reply
    .header("Content-Type", "application/json; charset=utf-8")
    .header("Content-Disposition", 'attachment; filename="aeroplane-chess-all-history.json"')
    .send(
      JSON.stringify(
        {
          game: "aeroplane-chess",
          exportedAt: new Date().toISOString(),
          totalMatches: records.length,
          matches: records
        },
        null,
        2
      )
    );
});

app.get("/api/history/:matchId", async (request, reply) => {
  const params = (request.params ?? {}) as { matchId?: unknown };
  const matchId = typeof params.matchId === "string" ? params.matchId : "";
  const record = table.getMatchHistoryRecord(matchId);
  if (!record) {
    reply.code(404).send({ error: "Match not found" });
    return;
  }
  return record;
});

app.setNotFoundHandler(async (request, reply) => {
  if (
    request.url.startsWith("/api/") ||
    request.url.startsWith("/sfx/") ||
    request.url.startsWith("/socket.io")
  ) {
    reply.code(404).send({ error: "Not Found" });
    return;
  }
  const indexHtml = path.join(distClient, "index.html");
  if (hasDistClient && fs.existsSync(indexHtml)) {
    const html = fs.readFileSync(indexHtml, "utf-8");
    reply.type("text/html; charset=utf-8").send(html);
    return;
  }
  reply.code(404).send("dist-client/index.html not built yet");
});

const io = new SocketIOServer(app.server, {
  cors: {
    origin: true,
    methods: ["GET", "POST"]
  }
});

table = new GameTable({
  emitState: (state, excludeSocketId) => {
    if (excludeSocketId) {
      io.except(excludeSocketId).emit("table:state", state);
    } else {
      io.emit("table:state", state);
    }
  },
  emitStateTo: (socketId, state) => {
    io.to(socketId).emit("table:state", state);
  },
  emitGameEvents: (payload) => {
    io.emit("game:events", payload);
  },
  emitRulesChanged: (notice) => {
    io.emit("rules:changed", notice);
  },
  emitError: (socketId, message) => {
    io.to(socketId).emit("table:error", { message });
  }
});

io.on("connection", (socket) => {
  const auth = socket.handshake.auth as { playerToken?: unknown; playerName?: unknown } | undefined;
  table.onConnect(socket.id, auth?.playerToken, auth?.playerName);

  socket.on("seat:claim", (payload?: { colorIdx?: unknown }) => {
    table.onSeatClaim(socket.id, payload?.colorIdx);
  });

  socket.on("seat:release", (payload?: { colorIdx?: unknown }) => {
    table.onSeatRelease(socket.id, payload?.colorIdx);
  });

  socket.on("seat:setMode", (payload?: { colorIdx?: unknown; mode?: unknown }) => {
    table.onSeatSetMode(socket.id, payload?.colorIdx, payload?.mode);
  });

  socket.on("seat:takeover", (payload?: { colorIdx?: unknown }) => {
    table.onSeatTakeover(socket.id, payload?.colorIdx);
  });

  socket.on("seat:setAutoPlay", (payload?: { colorIdx?: unknown; autoPlay?: unknown }) => {
    table.onSeatSetAutoPlay(socket.id, payload?.colorIdx, payload?.autoPlay);
  });

  socket.on(
    "seat:setAiConfig",
    (payload?: { colorIdx?: unknown; aiStrength?: unknown; aiStyle?: unknown }) => {
      table.onSeatSetAiConfig(
        socket.id,
        payload?.colorIdx,
        payload?.aiStrength,
        payload?.aiStyle
      );
    }
  );

  socket.on("seat:ready", (payload?: { ready?: unknown }) => {
    table.onSeatReady(socket.id, payload?.ready);
  });

  socket.on("player:rename", (payload?: { name?: unknown }) => {
    table.onRename(socket.id, payload?.name);
  });

  socket.on("rules:update", (payload?: { rules?: unknown; summary?: unknown }) => {
    table.onRulesUpdate(socket.id, payload?.rules, payload?.summary);
  });

  socket.on("rules:applyPreset", (payload?: { name?: unknown }) => {
    table.onRulesApplyPreset(socket.id, payload?.name);
  });

  socket.on("rules:savePreset", (payload?: { name?: unknown; description?: unknown }) => {
    table.onRulesSavePreset(socket.id, payload?.name, payload?.description);
  });

  socket.on("rules:deletePreset", (payload?: { name?: unknown }) => {
    table.onRulesDeletePreset(socket.id, payload?.name);
  });

  socket.on("game:start", () => {
    table.onGameStart(socket.id);
  });

  socket.on("game:roll", () => {
    table.onGameRoll(socket.id);
  });

  socket.on("game:move", (payload?: { moveId?: unknown }) => {
    table.onGameMove(socket.id, payload?.moveId);
  });

  socket.on("anim:done", (payload?: { batchId?: unknown; hidden?: unknown }) => {
    table.onAnimDone(socket.id, payload?.batchId, payload?.hidden);
  });

  socket.on("game:requestRestart", () => {
    table.onRequestRestart(socket.id);
  });

  socket.on("game:respondRestart", (payload?: { accept?: unknown }) => {
    table.onRespondRestart(socket.id, payload?.accept);
  });

  socket.on("disconnect", () => {
    table.onDisconnect(socket.id);
  });
});

await app.listen({ host: HOST, port: PORT });
app.log.info(`Aeroplane Chess server listening at http://${HOST}:${PORT}`);
