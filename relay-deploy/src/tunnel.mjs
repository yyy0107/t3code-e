import * as NodeCrypto from "node:crypto";

const WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_WS_MESSAGE_BYTES = 64 * 1024 * 1024;
const HEARTBEAT_INTERVAL_MS = 25_000;
const HEARTBEAT_TIMEOUT_MS = 15_000;
const WS_OPEN_TIMEOUT_MS = 15_000;
const INTERNAL_HTTP_TIMEOUT_MS = 10_000;

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "x-t3-tunnel-secret",
  "x-t3-forwarded-prefix",
]);

function encodeWsFrame(opcode, payload, masked = false) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || "");
  const len = data.length;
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
      frame[offset + i] = data[i] ^ mask[i & 3];
    }
  } else if (len > 0) {
    data.copy(frame, offset);
  }
  return frame;
}

function createClosePayload(code = 1000, reason = "") {
  const validCode =
    typeof code === "number" && code >= 1000 && code <= 4999 && code !== 1005 && code !== 1006
      ? code
      : 1000;
  const reasonBuf = Buffer.from(String(reason || "").slice(0, 120), "utf8");
  const buf = Buffer.allocUnsafe(2 + reasonBuf.length);
  buf.writeUInt16BE(validCode, 0);
  if (reasonBuf.length > 0) reasonBuf.copy(buf, 2);
  return buf;
}

export class RawWebSocket {
  constructor(socket, head = Buffer.alloc(0), { isClient = false } = {}) {
    this.socket = socket;
    this.isClient = isClient;
    this.closed = false;
    this.closeSent = false;
    this.buffer = Buffer.alloc(0);
    this.fragOpcode = null;
    this.fragChunks = [];
    this.fragBytes = 0;
    this.listeners = {
      message: [],
      close: [],
      pong: [],
      error: [],
    };

    try {
      socket.setNoDelay(true);
    } catch {
      // Ignore if socket does not support setNoDelay
    }

    socket.on("data", (chunk) => this.#onData(chunk));
    socket.on("error", (err) => {
      for (const fn of this.listeners.error) fn(err);
      this.#emitClose(1006, err?.message || "socket_error");
    });
    socket.on("close", () => {
      this.#emitClose(1006, "");
    });
    socket.on("end", () => {
      this.#emitClose(1000, "");
    });

    if (head && head.length > 0) {
      this.#onData(head);
    }
  }

  on(event, fn) {
    if (this.listeners[event]) this.listeners[event].push(fn);
    return this;
  }

  sendBinary(data) {
    if (this.closed || this.socket.destroyed) return false;
    try {
      return this.socket.write(encodeWsFrame(0x2, data, this.isClient));
    } catch {
      return false;
    }
  }

  sendText(text) {
    if (this.closed || this.socket.destroyed) return false;
    try {
      return this.socket.write(
        encodeWsFrame(0x1, Buffer.from(String(text), "utf8"), this.isClient),
      );
    } catch {
      return false;
    }
  }

  sendOpcode(opcode, payload) {
    if (this.closed || this.socket.destroyed) return false;
    try {
      return this.socket.write(encodeWsFrame(opcode, payload, this.isClient));
    } catch {
      return false;
    }
  }

  ping(payload = Buffer.alloc(0)) {
    if (this.closed || this.socket.destroyed) return false;
    try {
      return this.socket.write(encodeWsFrame(0x9, payload, this.isClient));
    } catch {
      return false;
    }
  }

  close(code = 1000, reason = "") {
    if (!this.closeSent && !this.socket.destroyed) {
      this.closeSent = true;
      try {
        this.socket.write(encodeWsFrame(0x8, createClosePayload(code, reason), this.isClient));
      } catch {
        // Ignore write errors on closing socket
      }
      try {
        this.socket.end();
      } catch {
        // Ignore
      }
    }
    this.#emitClose(code, reason);
  }

  terminate() {
    this.closeSent = true;
    try {
      this.socket.destroy();
    } catch {
      // Ignore
    }
    this.#emitClose(1006, "terminated");
  }

  #emitClose(code, reason) {
    if (this.closed) return;
    this.closed = true;
    this.buffer = Buffer.alloc(0);
    this.fragChunks = [];
    for (const fn of this.listeners.close) {
      try {
        fn(code, reason);
      } catch {
        // Ignore listener errors
      }
    }
  }

  #onData(chunk) {
    if (this.closed || !chunk || chunk.length === 0) return;
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);

    while (this.buffer.length >= 2 && !this.closed) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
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

      let payload;
      if (masked) {
        const maskKey = this.buffer.subarray(offset, offset + 4);
        const raw = this.buffer.subarray(offset + 4, totalFrameLen);
        payload = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i += 1) {
          payload[i] = raw[i] ^ maskKey[i & 3];
        }
      } else {
        payload = Buffer.from(this.buffer.subarray(offset, totalFrameLen));
      }

      this.buffer =
        totalFrameLen === this.buffer.length
          ? Buffer.alloc(0)
          : this.buffer.subarray(totalFrameLen);

      // Control frames (may be interleaved with fragmented data frames)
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
        if (!this.closed && !this.socket.destroyed) {
          try {
            this.socket.write(encodeWsFrame(0xa, payload, this.isClient));
          } catch {
            // Ignore
          }
        }
        continue;
      }
      if (opcode === 0xa) {
        for (const fn of this.listeners.pong) fn(payload);
        continue;
      }

      // Data frames
      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          for (const fn of this.listeners.message) fn(payload, opcode);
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
          for (const fn of this.listeners.message) fn(full, fullOpcode);
        }
      }
    }
  }
}

export function acceptWebSocketUpgrade(req, socket, head, { protocol = null } = {}) {
  const key = req.headers["sec-websocket-key"];
  if (typeof key !== "string" || !key.trim()) {
    rejectUpgrade(socket, 400, "Bad Request");
    return null;
  }
  const accept = NodeCrypto.createHash("sha1")
    .update(key.trim() + WS_MAGIC_GUID)
    .digest("base64");
  const lines = [
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${accept}`,
  ];
  if (protocol) {
    lines.push(`Sec-WebSocket-Protocol: ${protocol}`);
  }
  lines.push("", "");
  socket.write(lines.join("\r\n"));
  return new RawWebSocket(socket, head, { isClient: false });
}

export function rejectUpgrade(socket, status, message) {
  if (socket.destroyed) return;
  const body = String(message || "");
  try {
    socket.write(
      `HTTP/1.1 ${status} ${statusText(status)}\r\n` +
        `Content-Type: text/plain; charset=utf-8\r\n` +
        `Content-Length: ${Buffer.byteLength(body)}\r\n` +
        `Connection: close\r\n\r\n${body}`,
    );
  } catch {
    // Ignore write failure
  }
  try {
    socket.destroy();
  } catch {
    // Ignore
  }
}

function statusText(status) {
  switch (status) {
    case 400:
      return "Bad Request";
    case 401:
      return "Unauthorized";
    case 403:
      return "Forbidden";
    case 404:
      return "Not Found";
    case 502:
      return "Bad Gateway";
    case 504:
      return "Gateway Timeout";
    default:
      return "Error";
  }
}

export function encodeTunnelPacket(header, payload = null) {
  const headerBuf = Buffer.from(JSON.stringify(header), "utf8");
  const bodyBuf = payload && payload.length > 0 ? payload : null;
  const out = Buffer.allocUnsafe(4 + headerBuf.length + (bodyBuf ? bodyBuf.length : 0));
  out.writeUInt32BE(headerBuf.length, 0);
  headerBuf.copy(out, 4);
  if (bodyBuf) bodyBuf.copy(out, 4 + headerBuf.length);
  return out;
}

export function decodeTunnelPacket(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  const headerLen = buf.readUInt32BE(0);
  if (headerLen === 0 || 4 + headerLen > buf.length) return null;
  const header = JSON.parse(buf.subarray(4, 4 + headerLen).toString("utf8"));
  const payload = buf.subarray(4 + headerLen);
  return { header, payload };
}

function filterRequestHeaders(headers) {
  const out = {};
  for (const [key, value] of Object.entries(headers || {})) {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower) || value === undefined) continue;
    out[lower] = value;
  }
  return out;
}

function filterResponseHeaders(headers) {
  const out = {};
  for (const [key, value] of Object.entries(headers || {})) {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower) || value === undefined) continue;
    out[key] = value;
  }
  return out;
}

function normalizeFiniteRange(value, min, max, decimals = 1) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    return null;
  }
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function normalizeNonNegativeInt(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}

export function sanitizeHostMetrics(raw) {
  if (!raw || typeof raw !== "object") return null;
  const cpuPercent = normalizeFiniteRange(raw.cpuPercent, 0, 100, 1);
  const cpuTemperatureC = normalizeFiniteRange(raw.cpuTemperatureC, 0, 150, 1);
  const memoryTotalBytes = normalizeNonNegativeInt(raw.memoryTotalBytes);
  const rawMemoryUsed = normalizeNonNegativeInt(raw.memoryUsedBytes);
  const memoryUsedBytes =
    memoryTotalBytes !== null && memoryTotalBytes > 0 && rawMemoryUsed !== null
      ? Math.min(memoryTotalBytes, rawMemoryUsed)
      : null;
  const diskTotalBytes = normalizeNonNegativeInt(raw.diskTotalBytes);
  const rawDiskUsed = normalizeNonNegativeInt(raw.diskUsedBytes);
  const diskUsedBytes =
    diskTotalBytes !== null && diskTotalBytes > 0 && rawDiskUsed !== null
      ? Math.min(diskTotalBytes, rawDiskUsed)
      : null;
  const hasAny =
    cpuPercent !== null ||
    cpuTemperatureC !== null ||
    (memoryUsedBytes !== null && memoryTotalBytes !== null) ||
    (diskUsedBytes !== null && diskTotalBytes !== null);
  if (!hasAny) return null;
  const sampledAt =
    typeof raw.sampledAt === "string" && !Number.isNaN(Date.parse(raw.sampledAt))
      ? raw.sampledAt
      : new Date().toISOString();
  return {
    sampledAt,
    cpuPercent,
    cpuTemperatureC,
    memoryUsedBytes,
    memoryTotalBytes: memoryUsedBytes !== null ? memoryTotalBytes : null,
    diskUsedBytes,
    diskTotalBytes: diskUsedBytes !== null ? diskTotalBytes : null,
  };
}

class HostTunnel {
  constructor(environmentId, ws, onClose) {
    this.environmentId = environmentId;
    this.ws = ws;
    this.onClose = onClose;
    this.connectedAt = new Date().toISOString();
    this.latencyMs = null;
    this.lastPongAt = null;
    this.pingSentAt = null;
    this.metrics = null;
    this.httpStreams = new Map();
    this.wsStreams = new Map();
    this.nextStreamId = 1;
    this.closed = false;
    this.awaitingPong = false;

    this.initialPingTimer = setTimeout(() => {
      this.initialPingTimer = null;
      this.#sendPing();
    }, 0);
    if (typeof this.initialPingTimer.unref === "function") this.initialPingTimer.unref();

    this.pingTimer = setInterval(() => {
      this.#sendPing();
    }, HEARTBEAT_INTERVAL_MS);
    if (typeof this.pingTimer.unref === "function") this.pingTimer.unref();

    ws.on("pong", () => {
      this.awaitingPong = false;
      if (this.pingSentAt !== null) {
        this.latencyMs = Math.max(0, Date.now() - this.pingSentAt);
        this.pingSentAt = null;
      }
      this.lastPongAt = new Date().toISOString();
      if (this.pongTimer) {
        clearTimeout(this.pongTimer);
        this.pongTimer = null;
      }
    });

    ws.on("message", (payload) => {
      let packet;
      try {
        packet = decodeTunnelPacket(payload);
      } catch {
        return;
      }
      if (!packet || !packet.header || typeof packet.header.t !== "string") return;
      this.#handlePacket(packet.header, packet.payload);
    });

    ws.on("close", () => {
      this.#cleanup();
    });
  }

  sendPacket(header, payload = null) {
    if (this.closed) return false;
    return this.ws.sendBinary(encodeTunnelPacket(header, payload));
  }

  allocId(prefix) {
    return `${prefix}_${this.nextStreamId++}`;
  }

  close(code = 1000, reason = "") {
    if (this.closed) return;
    this.ws.close(code, reason);
    this.#cleanup();
  }

  #sendPing() {
    if (this.closed) return;
    if (this.awaitingPong) {
      this.close(1001, "heartbeat_timeout");
      return;
    }
    this.awaitingPong = true;
    this.pingSentAt = Date.now();
    this.ws.ping();
    this.pongTimer = setTimeout(() => {
      if (this.awaitingPong && !this.closed) {
        this.close(1001, "heartbeat_timeout");
      }
    }, HEARTBEAT_TIMEOUT_MS);
    if (typeof this.pongTimer.unref === "function") this.pongTimer.unref();
  }

  #cleanup() {
    if (this.closed) return;
    this.closed = true;
    if (this.initialPingTimer) {
      clearTimeout(this.initialPingTimer);
      this.initialPingTimer = null;
    }
    clearInterval(this.pingTimer);
    if (this.pongTimer) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
    for (const entry of this.httpStreams.values()) {
      entry.onTunnelClosed();
    }
    this.httpStreams.clear();
    for (const entry of this.wsStreams.values()) {
      entry.onTunnelClosed();
    }
    this.wsStreams.clear();
    if (this.onClose) this.onClose(this);
  }

  #handlePacket(header, payload) {
    const id = header.id;
    switch (header.t) {
      case "host_metrics": {
        const sanitized = sanitizeHostMetrics(header.metrics);
        if (sanitized !== null) {
          this.metrics = sanitized;
        }
        break;
      }
      case "http_res_start": {
        const stream = this.httpStreams.get(id);
        if (stream) stream.onStart(header.status, header.headers || {}, payload);
        break;
      }
      case "http_res_body": {
        const stream = this.httpStreams.get(id);
        if (stream) stream.onBody(payload);
        break;
      }
      case "http_res_end": {
        const stream = this.httpStreams.get(id);
        if (stream) {
          this.httpStreams.delete(id);
          stream.onEnd(payload);
        }
        break;
      }
      case "http_res_error": {
        const stream = this.httpStreams.get(id);
        if (stream) {
          this.httpStreams.delete(id);
          stream.onError(header.message || "Tunnel upstream error");
        }
        break;
      }
      case "ws_opened": {
        const stream = this.wsStreams.get(id);
        if (stream) stream.onOpened(header.protocol || null);
        break;
      }
      case "ws_open_error": {
        const stream = this.wsStreams.get(id);
        if (stream) {
          this.wsStreams.delete(id);
          stream.onOpenError(header.status || 502, header.message || "Upstream rejected WebSocket");
        }
        break;
      }
      case "ws_msg": {
        const stream = this.wsStreams.get(id);
        if (stream) stream.onMessage(payload, header.opcode === 1 ? 0x1 : 0x2);
        break;
      }
      case "ws_close": {
        const stream = this.wsStreams.get(id);
        if (stream) {
          this.wsStreams.delete(id);
          stream.onClose(header.code || 1000, header.reason || "");
        }
        break;
      }
      default:
        break;
    }
  }

  callJson({ path, body, host, proto, prefix, timeoutMs = INTERNAL_HTTP_TIMEOUT_MS }) {
    return new Promise((resolve, reject) => {
      if (this.closed) {
        const err = new Error("Environment tunnel is not connected");
        err.code = "TUNNEL_DOWN";
        reject(err);
        return;
      }
      const id = this.allocId("int");
      const chunks = [];
      let status = 502;
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.httpStreams.delete(id);
        this.sendPacket({ t: "http_req_abort", id });
        const err = new Error("Tunnel request timed out");
        err.name = "AbortError";
        reject(err);
      }, timeoutMs);

      const finish = (err, result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.httpStreams.delete(id);
        if (err) reject(err);
        else resolve(result);
      };

      this.httpStreams.set(id, {
        onStart: (resStatus, _headers, initialBody) => {
          status = Number(resStatus) || 502;
          if (initialBody && initialBody.length > 0) chunks.push(initialBody);
        },
        onBody: (chunk) => {
          if (chunk && chunk.length > 0) chunks.push(chunk);
        },
        onEnd: (tail) => {
          if (tail && tail.length > 0) chunks.push(tail);
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            json = null;
          }
          finish(null, { status, ok: status >= 200 && status < 300, json, text });
        },
        onError: (message) => {
          finish(new Error(message));
        },
        onTunnelClosed: () => {
          const err = new Error("Environment tunnel disconnected");
          err.code = "TUNNEL_DOWN";
          finish(err);
        },
      });

      const payload = Buffer.from(JSON.stringify(body), "utf8");
      const sent = this.sendPacket(
        {
          t: "http_req_start",
          id,
          method: "POST",
          path,
          headers: {
            "content-type": "application/json",
            "content-length": String(payload.length),
          },
          host,
          proto,
          prefix,
          end: true,
        },
        payload,
      );
      if (!sent) {
        const err = new Error("Environment tunnel write failed");
        err.code = "TUNNEL_DOWN";
        finish(err);
      }
    });
  }

  proxyHttp(req, res, { targetPath, host, proto, prefix, corsHeaders = {} }) {
    const id = this.allocId("http");
    let started = false;
    let ended = false;

    const cleanup = () => {
      this.httpStreams.delete(id);
    };

    const abortUpstream = () => {
      if (ended) return;
      ended = true;
      cleanup();
      this.sendPacket({ t: "http_req_abort", id });
    };

    this.httpStreams.set(id, {
      onStart: (status, headers, initialBody) => {
        if (ended || res.writableEnded) return;
        started = true;
        const filtered = filterResponseHeaders(headers);
        res.writeHead(Number(status) || 502, filtered);
        if (initialBody && initialBody.length > 0) {
          res.write(initialBody);
        }
      },
      onBody: (chunk) => {
        if (ended || res.writableEnded || !started) return;
        if (chunk && chunk.length > 0) res.write(chunk);
      },
      onEnd: (tail) => {
        if (ended) return;
        ended = true;
        cleanup();
        if (!started && !res.writableEnded) {
          res.writeHead(204);
        }
        if (!res.writableEnded) {
          if (tail && tail.length > 0) res.end(tail);
          else res.end();
        }
      },
      onError: (message) => {
        if (ended) return;
        ended = true;
        cleanup();
        if (!started && !res.writableEnded) {
          const payload = JSON.stringify({
            code: "tunnel_upstream_error",
            message: message || "Upstream host request failed.",
          });
          res.writeHead(502, {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Length": Buffer.byteLength(payload),
            ...corsHeaders,
          });
          res.end(payload);
        } else if (!res.writableEnded) {
          res.destroy();
        }
      },
      onTunnelClosed: () => {
        if (ended) return;
        ended = true;
        if (!started && !res.writableEnded) {
          const payload = JSON.stringify({
            code: "tunnel_down",
            message: "Environment tunnel disconnected.",
          });
          res.writeHead(502, {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Length": Buffer.byteLength(payload),
            ...corsHeaders,
          });
          res.end(payload);
        } else if (!res.writableEnded) {
          res.destroy();
        }
      },
    });

    res.on("close", () => {
      if (!ended && !res.writableFinished) {
        abortUpstream();
      }
    });

    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const sent = this.sendPacket({
      t: "http_req_start",
      id,
      method: req.method || "GET",
      path: targetPath,
      headers: filterRequestHeaders(req.headers),
      host,
      proto,
      prefix,
      end: !hasBody,
    });
    if (!sent) {
      this.httpStreams.get(id)?.onTunnelClosed();
      return;
    }

    if (hasBody) {
      req.on("data", (chunk) => {
        if (ended) return;
        if (!this.sendPacket({ t: "http_req_body", id }, chunk)) {
          this.httpStreams.get(id)?.onTunnelClosed();
        }
      });
      req.on("end", () => {
        if (ended) return;
        this.sendPacket({ t: "http_req_end", id });
      });
      req.on("error", () => {
        abortUpstream();
      });
    }
  }

  proxyWebSocket(req, socket, head, { targetPath, host, proto, prefix }) {
    const id = this.allocId("ws");
    let clientWs = null;
    let settled = false;

    const openTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      this.wsStreams.delete(id);
      this.sendPacket({ t: "ws_close", id, code: 1011, reason: "open_timeout" });
      rejectUpgrade(socket, 504, "Upstream WebSocket open timed out");
    }, WS_OPEN_TIMEOUT_MS);

    this.wsStreams.set(id, {
      onOpened: (protocol) => {
        if (settled) return;
        settled = true;
        clearTimeout(openTimer);
        clientWs = acceptWebSocketUpgrade(req, socket, head, { protocol });
        if (!clientWs) {
          this.wsStreams.delete(id);
          this.sendPacket({ t: "ws_close", id, code: 1002, reason: "upgrade_failed" });
          return;
        }
        clientWs.on("message", (payload, opcode) => {
          if (this.closed) return;
          this.sendPacket({ t: "ws_msg", id, opcode }, payload);
        });
        clientWs.on("close", (code, reason) => {
          this.wsStreams.delete(id);
          this.sendPacket({ t: "ws_close", id, code, reason });
        });
      },
      onOpenError: (status, message) => {
        if (settled) return;
        settled = true;
        clearTimeout(openTimer);
        rejectUpgrade(socket, status || 502, message || "Upstream rejected WebSocket");
      },
      onMessage: (payload, opcode) => {
        if (!clientWs) return;
        clientWs.sendOpcode(opcode, payload);
      },
      onClose: (code, reason) => {
        clearTimeout(openTimer);
        if (clientWs) {
          clientWs.close(code, reason);
        } else if (!settled) {
          settled = true;
          rejectUpgrade(socket, 502, reason || "Upstream closed WebSocket");
        }
      },
      onTunnelClosed: () => {
        clearTimeout(openTimer);
        if (clientWs) {
          clientWs.close(1011, "tunnel_disconnected");
        } else if (!settled) {
          settled = true;
          rejectUpgrade(socket, 502, "Environment tunnel disconnected");
        }
      },
    });

    socket.on("close", () => {
      if (!settled) {
        settled = true;
        clearTimeout(openTimer);
        this.wsStreams.delete(id);
        this.sendPacket({ t: "ws_close", id, code: 1001, reason: "client_closed" });
      }
    });

    const sent = this.sendPacket({
      t: "ws_open",
      id,
      path: targetPath,
      headers: filterRequestHeaders(req.headers),
      host,
      proto,
      prefix,
    });
    if (!sent) {
      settled = true;
      clearTimeout(openTimer);
      this.wsStreams.delete(id);
      rejectUpgrade(socket, 502, "Environment tunnel disconnected");
    }
  }
}

export class TunnelRegistry {
  constructor() {
    this.hosts = new Map();
  }

  attachHost(environmentId, req, socket, head, { onClose } = {}) {
    const ws = acceptWebSocketUpgrade(req, socket, head);
    if (!ws) return null;

    const existing = this.hosts.get(environmentId);
    const tunnel = new HostTunnel(environmentId, ws, (closedTunnel) => {
      const isCurrent = this.hosts.get(environmentId) === closedTunnel;
      if (isCurrent) {
        this.hosts.delete(environmentId);
      }
      if (onClose) onClose(closedTunnel, { replaced: !isCurrent });
    });
    this.hosts.set(environmentId, tunnel);
    if (existing) {
      existing.close(1000, "replaced_by_new_connection");
    }
    return tunnel;
  }

  getHost(environmentId) {
    const host = this.hosts.get(environmentId);
    return host && !host.closed ? host : null;
  }

  hasHost(environmentId) {
    return this.getHost(environmentId) !== null;
  }

  disconnectHost(environmentId, reason = "unlinked") {
    const host = this.hosts.get(environmentId);
    if (!host) return;
    this.hosts.delete(environmentId);
    host.close(1000, reason);
  }

  closeAll() {
    for (const host of this.hosts.values()) {
      host.close(1001, "relay_shutdown");
    }
    this.hosts.clear();
  }
}
