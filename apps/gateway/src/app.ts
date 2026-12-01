import { WebSocket, WebSocketServer } from "ws";
import { createService } from "../../../packages/shared/src/service.js";
import type { Config } from "../../../packages/shared/src/config.js";
import { connect } from "../../../packages/db/src/connections.js";
import { presenceStore } from "../../../packages/db/src/presence.js";
import { gatewayFrame } from "../../../packages/shared/src/location.js";
import { redeemTicket } from "../../api/src/auth/tokens.js";

export function buildGateway(config: Config, mode: "development" | "test") {
  const db = connect(config, mode);
  const app = createService("gateway", config, mode, db);
  const server = new WebSocketServer({ noServer: true, maxPayload: 8192 });
  const store = presenceStore(
    db.pool,
    db.redis,
    config.HEARTBEAT_DEGRADED_SECONDS,
  );
  app.server.on("upgrade", (request, socket, head) => {
    if (request.url !== "/ws") return socket.destroy();
    server.handleUpgrade(request, socket, head, (ws) =>
      server.emit("connection", ws, request),
    );
  });
  server.on("connection", (socket) => {
    let session: Awaited<ReturnType<typeof redeemTicket>>;
    let unitId: string | undefined;
    let inbox = Promise.resolve();
    const deadline = setTimeout(
      () => socket.close(4401, "Authentication required"),
      5000,
    );
    let heartbeatTimer: ReturnType<typeof setTimeout> | undefined;
    let leaseTimer: ReturnType<typeof setTimeout> | undefined;
    const alive = () => {
      clearTimeout(heartbeatTimer);
      heartbeatTimer = setTimeout(
        () => socket.close(4408, "Heartbeat timed out"),
        config.HEARTBEAT_DEGRADED_SECONDS * 1000,
      );
    };
    socket.on("error", (error) =>
      app.log.warn({ err: error }, "WebSocket error"),
    );
    socket.on("close", () => {
      clearTimeout(deadline);
      clearTimeout(heartbeatTimer);
      clearTimeout(leaseTimer);
    });
    socket.on("message", (raw) => {
      inbox = inbox
        .then(async () => {
          if (socket.readyState !== WebSocket.OPEN) return;
          const frame = gatewayFrame.parse(JSON.parse(raw.toString()));
          if (!session) {
            if (frame.type !== "auth")
              return socket.close(4401, "Authentication required");
            session = await redeemTicket(db.redis, frame.ticket);
            if (!session) return socket.close(4401, "Invalid ticket");
            clearTimeout(deadline);
            if (session.actor.role === "responder") {
              const { rows } = await db.pool.query<{ id: string }>(
                "SELECT id FROM responders WHERE user_id=$1",
                [session.actor.id],
              );
              unitId = rows[0]?.id;
              if (unitId) await store.heartbeat(unitId);
            }
            alive();
            if (socket.readyState !== WebSocket.OPEN) {
              clearTimeout(heartbeatTimer);
              return;
            }
            leaseTimer = setTimeout(
              () => socket.close(4401, "Access token expired"),
              Math.max(0, session.expiresAt * 1000 - Date.now()),
            );
            socket.send(JSON.stringify({ type: "authenticated" }));
            return;
          }
          if (frame.type === "ping") {
            if (unitId) await store.heartbeat(unitId);
            alive();
            socket.send(JSON.stringify({ type: "pong" }));
          } else if (frame.type === "loc" && unitId) {
            await store.location(unitId, frame);
            alive();
          } else {
            socket.send(JSON.stringify({ type: "error", code: "FORBIDDEN" }));
          }
        })
        .catch((error: unknown) => {
          app.log.warn({ err: error }, "WebSocket frame rejected");
          if (socket.readyState === WebSocket.OPEN)
            socket.send(
              JSON.stringify({ type: "error", code: "INVALID_FRAME" }),
            );
        });
    });
  });
  app.addHook("preClose", async () => {
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });
  return app;
}
