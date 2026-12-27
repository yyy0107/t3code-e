// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-date -- Raw RFC 6455 reverse-tunnel transport over Node HTTP/HTTPS sockets.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import type * as NodeNet from "node:net";
import type { RelayEnvironmentMetrics } from "@t3tools/contracts/relay";

import {
  SELF_HOSTED_FORWARDED_PREFIX_HEADER,
  SELF_HOSTED_TUNNEL_SECRET,
  SELF_HOSTED_TUNNEL_SECRET_HEADER,
} from "../requestUrl.ts";

const WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_WS_MESSAGE_BYTES = 64 * 1024 * 1024;
const INITIAL_RECONNECT_MS = 1_000;
const MAX_RECONNECT_MS = 30_000;
const STABLE_CONNECTION_MS = 15_000;
const CONNECT_TIMEOUT_MS = 15_000;
const DEFAULT_METRICS_REPORT_INTERVAL_MS = 30_000;

const STRIPPED_UPSTREAM_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "sec-websocket-key",
  "sec-websocket-version",
  "sec-websocket-extensions",
  "sec-websocket-accept",
  "host",
  SELF_HOSTED_TUNNEL_SECRET_HEADER,
  SELF_HOSTED_FORWARDED_PREFIX_HEADER,
]);

function encodeWsFrame(opcode: number, payload: Buffer, masked: boolean): Buffer {
  const len = payload.length;
  let headerLen = 2;
  if (len >= 126 && len < 65536) headerLen += 2;
  else if (len >= 65536) headerLen += 8;
  if (masked) headerLen += 4;

  const frame = Buffer.allocUnsafe(headerLen + len);
  frame[0] = 0x80 | (opcode & 0x0f);
  const maskBit = masked ? 0x80 : 0x00;
  let offset = 2;
  if (len < 126) {
    frame[1] = maskBit | len;
  } else if (len < 65536) {
    frame[1] = maskBit | 126;
    frame.writeUInt16BE(len, 2);
    offset = 4;
  } else {
    frame[1] = maskBit | 127;
    frame.writeBigUInt64BE(BigInt(len), 2);
    offset = 10;
  }

  if (masked) {
    const mask = NodeCrypto.randomBytes(4);
    mask.copy(frame, offset);
    offset += 4;
    for (let i = 0; i < len; i += 1) {
      frame[offset + i] = payload[i]! ^ mask[i & 3]!;
    }
  } else if (len > 0) {
    payload.copy(frame, offset);
  }
  return frame;
}

function createClosePayload(code = 1000, reason = ""): Buffer {
  const validCode =
    Number.isInteger(code) && code >= 1000 && code <= 4999 && code !== 1005 && code !== 1006
      ? code
      : 1000;
  const reasonBuf = Buffer.from(reason.slice(0, 120), "utf8");
  const buf = Buffer.allocUnsafe(2 + reasonBuf.length);
  buf.writeUInt16BE(validCode, 0);
  if (reasonBuf.length > 0) reasonBuf.copy(buf, 2);
  return buf;
}

function encodeTunnelPacket(header: Record<string, unknown>, payload?: Buffer | null): Buffer {
  const headerBuf = Buffer.from(JSON.stringify(header), "utf8");
  const bodyBuf = payload && payload.length > 0 ? payload : null;
  const out = Buffer.allocUnsafe(4 + headerBuf.length + (bodyBuf ? bodyBuf.length : 0));
  out.writeUInt32BE(headerBuf.length, 0);
  headerBuf.copy(out, 4);
  if (bodyBuf) bodyBuf.copy(out, 4 + headerBuf.length);
  return out;
}

function decodeTunnelPacket(
  buf: Buffer,
): { readonly header: Record<string, unknown>; readonly payload: Buffer } | null {
  if (buf.length < 4) return null;
  const headerLen = buf.readUInt32BE(0);
  if (headerLen === 0 || 4 + headerLen > buf.length) return null;
  const parsed: unknown = JSON.parse(buf.subarray(4, 4 + headerLen).toString("utf8"));
  if (typeof parsed !== "object" || parsed === null) return null;
  return {
    header: parsed as Record<string, unknown>,
    payload: buf.subarray(4 + headerLen),
  };
}

class ClientWebSocket {
  private readonly socket: NodeNet.Socket;
  private closed = false;
  private closeSent = false;
  private buffer: Buffer = Buffer.alloc(0);
  private fragOpcode: number | null = null;
  private fragChunks: Array<Buffer> = [];
  private fragBytes = 0;
  private readonly onMessageFns: Array<(payload: Buffer, opcode: number) => void> = [];
  private readonly onCloseFns: Array<(code: number, reason: string) => void> = [];

  constructor(socket: NodeNet.Socket, head: Buffer) {
    this.socket = socket;
    try {
      socket.setNoDelay(true);
    } catch {
      // Ignore sockets without setNoDelay
    }
    socket.on("data", (chunk: Buffer) => this.onData(chunk));
    socket.on("error", (err) => this.emitClose(1006, err.message));
    socket.on("close", () => this.emitClose(1006, ""));
    socket.on("end", () => this.emitClose(1000, ""));
    if (head.length > 0) this.onData(head);
  }

  onMessage(fn: (payload: Buffer, opcode: number) => void): void {
    this.onMessageFns.push(fn);
  }

  onClose(fn: (code: number, reason: string) => void): void {
    this.onCloseFns.push(fn);
  }

  sendOpcode(opcode: number, payload: Buffer): boolean {
    if (this.closed || this.socket.destroyed) return false;
    try {
      return this.socket.write(encodeWsFrame(opcode, payload, true));
    } catch {
      return false;
    }
  }

  sendBinary(payload: Buffer): boolean {
    return this.sendOpcode(0x2, payload);
  }

  close(code = 1000, reason = ""): void {
    if (!this.closeSent && !this.socket.destroyed) {
      this.closeSent = true;
      try {
        this.socket.write(encodeWsFrame(0x8, createClosePayload(code, reason), true));
      } catch {
        // Ignore write error during close
      }
      try {
        this.socket.end();
      } catch {
        // Ignore
      }
    }
    this.emitClose(code, reason);
  }

  private emitClose(code: number, reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.buffer = Buffer.alloc(0);
    this.fragChunks = [];
    for (const fn of this.onCloseFns) {
      try {
        fn(code, reason);
      } catch {
        // Ignore listener error
      }
    }
  }

  private onData(chunk: Buffer): void {
    if (this.closed || chunk.length === 0) return;
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);

    while (this.buffer.length >= 2 && !this.closed) {
      const b0 = this.buffer[0]!;
      const b1 = this.buffer[1]!;
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        const bigLen = this.buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_WS_MESSAGE_BYTES)) {
          this.close(1009, "Message too big");
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_WS_MESSAGE_BYTES) {
        this.close(1009, "Message too big");
        return;
      }

      const maskLen = masked ? 4 : 0;
      const totalFrameLen = offset + maskLen + payloadLen;
      if (this.buffer.length < totalFrameLen) return;

      let payload: Buffer;
      if (masked) {
        const maskKey = this.buffer.subarray(offset, offset + 4);
        const raw = this.buffer.subarray(offset + 4, totalFrameLen);
        payload = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i += 1) {
          payload[i] = raw[i]! ^ maskKey[i & 3]!;
        }
      } else {
        payload = Buffer.from(this.buffer.subarray(offset, totalFrameLen));
      }

      this.buffer =
        totalFrameLen === this.buffer.length
          ? Buffer.alloc(0)
          : this.buffer.subarray(totalFrameLen);

      if (opcode === 0x8) {
        let code = 1000;
        let reason = "";
        if (payload.length >= 2) {
          code = payload.readUInt16BE(0);
          reason = payload.subarray(2).toString("utf8");
        }
        this.close(code, reason);
        return;
      }
      if (opcode === 0x9) {
        this.sendOpcode(0xa, payload);
        continue;
      }
      if (opcode === 0xa) {
        continue;
      }

      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          for (const fn of this.onMessageFns) fn(payload, opcode);
        } else {
          this.fragOpcode = opcode;
          this.fragChunks = [payload];
          this.fragBytes = payload.length;
        }
      } else if (opcode === 0x0) {
        if (this.fragOpcode === null) {
          this.close(1002, "Unexpected continuation frame");
          return;
        }
        this.fragBytes += payload.length;
        if (this.fragBytes > MAX_WS_MESSAGE_BYTES) {
          this.close(1009, "Message too big");
          return;
        }
        this.fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(this.fragChunks);
          const fullOpcode = this.fragOpcode;
          this.fragOpcode = null;
          this.fragChunks = [];
          this.fragBytes = 0;
          for (const fn of this.onMessageFns) fn(full, fullOpcode);
        }
      }
    }
  }
}

interface DialWebSocketResult {
  readonly ws: ClientWebSocket;
  readonly protocol: string | null;
}

interface DialWebSocketHttpFailure {
  readonly _tag: "DialWebSocketHttpFailure";
  readonly status: number;
  readonly message: string;
}

function isDialWebSocketHttpFailure(value: unknown): value is DialWebSocketHttpFailure {
  return (
    typeof value === "object" &&
    value !== null &&
    "_tag" in value &&
    (value as { _tag?: unknown })._tag === "DialWebSocketHttpFailure"
  );
}

function dialRawWebSocket(
  targetUrl: string,
  headers: NodeHttp.OutgoingHttpHeaders,
  timeoutMs = CONNECT_TIMEOUT_MS,
): Promise<DialWebSocketResult> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const isSecure = parsed.protocol === "https:" || parsed.protocol === "wss:";
    const key = NodeCrypto.randomBytes(16).toString("base64");
    const expectedAccept = NodeCrypto.createHash("sha1")
      .update(key + WS_MAGIC_GUID)
      .digest("base64");

    let settled = false;
    const finish = (err: unknown, result?: DialWebSocketResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err !== null && err !== undefined) reject(err);
      else resolve(result!);
    };

    const requestHeaders: NodeHttp.OutgoingHttpHeaders = { ...headers };
    requestHeaders.connection = "Upgrade";
    requestHeaders.upgrade = "websocket";
    requestHeaders["sec-websocket-version"] = "13";
    requestHeaders["sec-websocket-key"] = key;

    const httpModule = isSecure ? NodeHttps : NodeHttp;
    const req = httpModule.request({
      hostname: parsed.hostname,
      port: parsed.port ? Number(parsed.port) : isSecure ? 443 : 80,
      path: `${parsed.pathname}${parsed.search}`,
      method: "GET",
      headers: requestHeaders,
    });

    const timer = setTimeout(() => {
      req.destroy();
      finish(new Error("WebSocket upgrade timed out"));
    }, timeoutMs);

    req.on("upgrade", (res, socket, head) => {
      const accept = String(res.headers["sec-websocket-accept"] ?? "").trim();
      if (accept !== expectedAccept) {
        socket.destroy();
        finish(new Error("Invalid Sec-WebSocket-Accept header"));
        return;
      }
      const protocolHeader = res.headers["sec-websocket-protocol"];
      const protocol =
        typeof protocolHeader === "string" && protocolHeader.trim().length > 0
          ? protocolHeader.trim()
          : null;
      finish(null, { ws: new ClientWebSocket(socket, head), protocol });
    });

    req.on("response", (res) => {
      const chunks: Array<Buffer> = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8").trim();
        finish({
          _tag: "DialWebSocketHttpFailure",
          status: res.statusCode ?? 502,
          message: body || `WebSocket upgrade rejected (HTTP ${res.statusCode ?? 502})`,
        } satisfies DialWebSocketHttpFailure);
      });
    });

    req.on("error", (err) => {
      finish(err);
    });

    req.end();
  });
}

function buildLocalForwardHeaders(
  rawHeaders: unknown,
  host: unknown,
  proto: unknown,
  prefix: unknown,
): NodeHttp.OutgoingHttpHeaders {
  const out: NodeHttp.OutgoingHttpHeaders = {};
  if (typeof rawHeaders === "object" && rawHeaders !== null) {
    for (const [key, value] of Object.entries(rawHeaders as Record<string, unknown>)) {
      const lower = key.toLowerCase();
      if (STRIPPED_UPSTREAM_HEADERS.has(lower)) continue;
      if (typeof value === "string") {
        out[lower] = value;
      } else if (Array.isArray(value)) {
        out[lower] = value.map(String);
      }
    }
  }
  if (typeof host === "string" && host.length > 0) {
    out.host = host;
  }
  if (typeof proto === "string" && (proto === "http" || proto === "https")) {
    out["x-forwarded-proto"] = proto;
  }
  if (typeof prefix === "string" && prefix.startsWith("/")) {
    out[SELF_HOSTED_FORWARDED_PREFIX_HEADER] = prefix;
  }
  out[SELF_HOSTED_TUNNEL_SECRET_HEADER] = SELF_HOSTED_TUNNEL_SECRET;
  return out;
}

export interface SelfHostedTunnelClientOptions {
  readonly relayUrl: string;
  readonly connectorToken: string;
  readonly localOrigin: string;
  readonly readHostMetrics?: () => Promise<RelayEnvironmentMetrics | null>;
  readonly metricsIntervalMs?: number;
  readonly onConnected?: () => void;
  readonly onDisconnected?: () => void;
  readonly onUnauthorized?: () => void;
}

export class SelfHostedTunnelClient {
  private readonly options: SelfHostedTunnelClientOptions;
  private readonly localUrl: URL;
  private stopped = false;
  private connected = false;
  private activeWs: ClientWebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private metricsTimer: ReturnType<typeof setInterval> | null = null;
  private metricsInFlight = false;
  private reconnectDelayMs = INITIAL_RECONNECT_MS;
  private readonly httpRequests = new Map<string, NodeHttp.ClientRequest>();
  private readonly wsStreams = new Map<string, ClientWebSocket>();

  constructor(options: SelfHostedTunnelClientOptions) {
    this.options = options;
    this.localUrl = new URL(options.localOrigin);
  }

  get isConnected(): boolean {
    return this.connected;
  }

  get relayHostname(): string {
    try {
      return new URL(this.options.relayUrl).host;
    } catch {
      return this.options.relayUrl;
    }
  }

  get localOrigin(): string {
    return this.options.localOrigin;
  }

  start(): void {
    if (this.stopped) return;
    void this.connectOnce();
  }

  stop(): void {
    this.stopped = true;
    this.stopMetricsReporting();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.cleanupActiveStreams();
    if (this.activeWs !== null) {
      const ws = this.activeWs;
      this.activeWs = null;
      ws.close(1000, "client_shutdown");
    }
    if (this.connected) {
      this.connected = false;
      this.options.onDisconnected?.();
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== null) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(this.reconnectDelayMs * 2, MAX_RECONNECT_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped) void this.connectOnce();
    }, delay);
    if (typeof this.reconnectTimer.unref === "function") this.reconnectTimer.unref();
  }

  private async connectOnce(): Promise<void> {
    if (this.stopped) return;
    const connectUrl = `${this.options.relayUrl.replace(/\/+$/u, "")}/v1/tunnel/connect`;
    const startedAt = Date.now();
    try {
      const { ws } = await dialRawWebSocket(connectUrl, {
        authorization: `Bearer ${this.options.connectorToken}`,
      });
      if (this.stopped) {
        ws.close(1000, "client_shutdown");
        return;
      }
      this.activeWs = ws;
      this.connected = true;
      this.options.onConnected?.();
      this.startMetricsReporting(ws);

      ws.onMessage((payload) => {
        let packet: ReturnType<typeof decodeTunnelPacket> = null;
        try {
          packet = decodeTunnelPacket(payload);
        } catch {
          return;
        }
        if (!packet || typeof packet.header.t !== "string") return;
        this.handlePacket(ws, packet.header, packet.payload);
      });

      ws.onClose(() => {
        if (this.activeWs === ws) {
          this.activeWs = null;
          this.stopMetricsReporting();
        }
        this.cleanupActiveStreams();
        if (this.connected) {
          this.connected = false;
          this.options.onDisconnected?.();
        }
        if (Date.now() - startedAt >= STABLE_CONNECTION_MS) {
          this.reconnectDelayMs = INITIAL_RECONNECT_MS;
        }
        this.scheduleReconnect();
      });
    } catch (err) {
      if (this.stopped) return;
      if (isDialWebSocketHttpFailure(err) && (err.status === 401 || err.status === 403)) {
        this.stopped = true;
        this.options.onUnauthorized?.();
        return;
      }
      this.scheduleReconnect();
    }
  }

  private startMetricsReporting(ws: ClientWebSocket): void {
    this.stopMetricsReporting();
    const readMetrics = this.options.readHostMetrics;
    if (!readMetrics) return;
    const reportOnce = () => {
      if (this.stopped || this.activeWs !== ws || this.metricsInFlight) return;
      this.metricsInFlight = true;
      void readMetrics()
        .then((metrics) => {
          if (metrics !== null && !this.stopped && this.activeWs === ws) {
            this.sendPacket(ws, { t: "host_metrics", metrics });
          }
        })
        .catch(() => undefined)
        .finally(() => {
          this.metricsInFlight = false;
        });
    };
    reportOnce();
    const intervalMs = Math.max(
      1_000,
      this.options.metricsIntervalMs ?? DEFAULT_METRICS_REPORT_INTERVAL_MS,
    );
    this.metricsTimer = setInterval(reportOnce, intervalMs);
    if (typeof this.metricsTimer.unref === "function") this.metricsTimer.unref();
  }

  private stopMetricsReporting(): void {
    if (this.metricsTimer !== null) {
      clearInterval(this.metricsTimer);
      this.metricsTimer = null;
    }
  }

  private cleanupActiveStreams(): void {
    for (const req of this.httpRequests.values()) {
      req.destroy();
    }
    this.httpRequests.clear();
    for (const ws of this.wsStreams.values()) {
      ws.close(1011, "tunnel_disconnected");
    }
    this.wsStreams.clear();
  }

  private sendPacket(
    ws: ClientWebSocket,
    header: Record<string, unknown>,
    payload?: Buffer | null,
  ): void {
    ws.sendBinary(encodeTunnelPacket(header, payload));
  }

  private handlePacket(
    tunnelWs: ClientWebSocket,
    header: Record<string, unknown>,
    payload: Buffer,
  ): void {
    const type = header.t;
    const id = typeof header.id === "string" ? header.id : "";
    if (!id) return;

    switch (type) {
      case "http_req_start":
        this.handleHttpStart(tunnelWs, id, header, payload);
        break;
      case "http_req_body": {
        const req = this.httpRequests.get(id);
        if (req && !req.destroyed && payload.length > 0) {
          req.write(payload);
        }
        break;
      }
      case "http_req_end": {
        const req = this.httpRequests.get(id);
        if (req && !req.destroyed) {
          req.end();
        }
        break;
      }
      case "http_req_abort": {
        const req = this.httpRequests.get(id);
        if (req) {
          this.httpRequests.delete(id);
          req.destroy();
        }
        break;
      }
      case "ws_open":
        void this.handleWsOpen(tunnelWs, id, header);
        break;
      case "ws_msg": {
        const localWs = this.wsStreams.get(id);
        if (localWs) {
          const opcode = header.opcode === 1 ? 0x1 : 0x2;
          localWs.sendOpcode(opcode, payload);
        }
        break;
      }
      case "ws_close": {
        const localWs = this.wsStreams.get(id);
        if (localWs) {
          this.wsStreams.delete(id);
          localWs.close(
            typeof header.code === "number" ? header.code : 1000,
            typeof header.reason === "string" ? header.reason : "",
          );
        }
        break;
      }
      default:
        break;
    }
  }

  private handleHttpStart(
    tunnelWs: ClientWebSocket,
    id: string,
    header: Record<string, unknown>,
    initialPayload: Buffer,
  ): void {
    const method = typeof header.method === "string" ? header.method : "GET";
    const path = typeof header.path === "string" && header.path.startsWith("/") ? header.path : "/";
    const headers = buildLocalForwardHeaders(
      header.headers,
      header.host,
      header.proto,
      header.prefix,
    );
    const localReq = NodeHttp.request(
      {
        hostname: this.localUrl.hostname,
        port: Number(this.localUrl.port || 80),
        method,
        path,
        headers,
      },
      (localRes) => {
        let headerSent = false;
        const responseHeaders: Record<string, string | Array<string>> = {};
        for (const [k, v] of Object.entries(localRes.headers)) {
          if (v !== undefined) responseHeaders[k] = v;
        }
        const status = localRes.statusCode ?? 502;

        localRes.on("data", (chunk: Buffer) => {
          if (!headerSent) {
            headerSent = true;
            this.sendPacket(
              tunnelWs,
              { t: "http_res_start", id, status, headers: responseHeaders },
              chunk,
            );
          } else {
            this.sendPacket(tunnelWs, { t: "http_res_body", id }, chunk);
          }
        });

        localRes.on("end", () => {
          this.httpRequests.delete(id);
          if (!headerSent) {
            headerSent = true;
            this.sendPacket(tunnelWs, {
              t: "http_res_start",
              id,
              status,
              headers: responseHeaders,
            });
          }
          this.sendPacket(tunnelWs, { t: "http_res_end", id });
        });

        localRes.on("error", (err) => {
          this.httpRequests.delete(id);
          this.sendPacket(tunnelWs, {
            t: "http_res_error",
            id,
            message: err.message || "Local response failed",
          });
        });
      },
    );

    this.httpRequests.set(id, localReq);

    localReq.on("error", (err) => {
      if (!this.httpRequests.has(id)) return;
      this.httpRequests.delete(id);
      this.sendPacket(tunnelWs, {
        t: "http_res_error",
        id,
        message: err.message || "Local request failed",
      });
    });

    if (initialPayload.length > 0) {
      localReq.write(initialPayload);
    }
    if (header.end === true) {
      localReq.end();
    }
  }

  private async handleWsOpen(
    tunnelWs: ClientWebSocket,
    id: string,
    header: Record<string, unknown>,
  ): Promise<void> {
    const path = typeof header.path === "string" && header.path.startsWith("/") ? header.path : "/";
    const headers = buildLocalForwardHeaders(
      header.headers,
      header.host,
      header.proto,
      header.prefix,
    );
    const localWsUrl = `http://${this.localUrl.hostname}:${this.localUrl.port || "80"}${path}`;
    try {
      const { ws: localWs, protocol } = await dialRawWebSocket(localWsUrl, headers);
      if (this.stopped || this.activeWs !== tunnelWs) {
        localWs.close(1001, "tunnel_closed");
        return;
      }
      this.wsStreams.set(id, localWs);
      this.sendPacket(tunnelWs, {
        t: "ws_opened",
        id,
        ...(protocol ? { protocol } : {}),
      });
      localWs.onMessage((payload, opcode) => {
        this.sendPacket(tunnelWs, { t: "ws_msg", id, opcode }, payload);
      });
      localWs.onClose((code, reason) => {
        if (this.wsStreams.get(id) === localWs) {
          this.wsStreams.delete(id);
        }
        this.sendPacket(tunnelWs, { t: "ws_close", id, code, reason });
      });
    } catch (err) {
      const status = isDialWebSocketHttpFailure(err) ? err.status : 502;
      const message = isDialWebSocketHttpFailure(err)
        ? err.message
        : err instanceof Error
          ? err.message
          : "Local WebSocket failed";
      this.sendPacket(tunnelWs, { t: "ws_open_error", id, status, message });
    }
  }
}
