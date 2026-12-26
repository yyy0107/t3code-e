import * as NodeCrypto from "node:crypto";

export function base64UrlEncode(input) {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : Buffer.from(input);
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlDecodeToBuffer(input) {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, "base64");
}

export function base64UrlDecodeToString(input) {
  return base64UrlDecodeToBuffer(input).toString("utf8");
}

export function sha256Base64Url(input) {
  return base64UrlEncode(NodeCrypto.createHash("sha256").update(input).digest());
}

export function sha256Hex(input) {
  return NodeCrypto.createHash("sha256").update(input).digest("hex");
}

export function randomToken(bytes = 32) {
  return base64UrlEncode(NodeCrypto.randomBytes(bytes));
}

export function hashPassword(password) {
  const salt = NodeCrypto.randomBytes(16);
  const derived = NodeCrypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
}

export function verifyPassword(password, storedHash) {
  const parts = String(storedHash).split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const salt = Buffer.from(parts[1], "hex");
  const expected = Buffer.from(parts[2], "hex");
  if (salt.length === 0 || expected.length === 0) return false;
  const actual = NodeCrypto.scryptSync(password, salt, expected.length, { N: 16384, r: 8, p: 1 });
  return actual.length === expected.length && NodeCrypto.timingSafeEqual(actual, expected);
}

export function generateEd25519KeyPair() {
  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return {
    publicKeyPem: publicKey.trim(),
    privateKeyPem: privateKey.trim(),
  };
}

export function exportPublicKeyJwk(publicKeyPem) {
  const keyObj = NodeCrypto.createPublicKey(publicKeyPem);
  return keyObj.export({ format: "jwk" });
}

/** RFC 7638 JWK thumbprint for Ed25519 (OKP) or P-256 (EC) keys. */
export function computeJwkThumbprint(jwk) {
  let canonical;
  if (jwk.kty === "OKP") {
    canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x });
  } else if (jwk.kty === "EC") {
    canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  } else if (jwk.kty === "RSA") {
    canonical = JSON.stringify({ e: jwk.e, kty: jwk.kty, n: jwk.n });
  } else {
    throw new Error(`Unsupported JWK kty: ${String(jwk.kty)}`);
  }
  return sha256Base64Url(canonical);
}

export function ed25519KeyId(publicKeyPem) {
  return computeJwkThumbprint(exportPublicKeyJwk(publicKeyPem));
}

export function signEd25519Jwt({ privateKeyPem, typ, kid, payload }) {
  const header = { alg: "EdDSA", typ, ...(kid ? { kid } : {}) };
  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const keyObj = NodeCrypto.createPrivateKey(privateKeyPem);
  const sig = NodeCrypto.sign(null, Buffer.from(signingInput, "utf8"), keyObj);
  return `${signingInput}.${base64UrlEncode(sig)}`;
}

export function decodeJwtUnverified(token) {
  const segments = String(token).split(".");
  if (segments.length !== 3) {
    throw new Error("Invalid compact JWT format");
  }
  const header = JSON.parse(base64UrlDecodeToString(segments[0]));
  const payload = JSON.parse(base64UrlDecodeToString(segments[1]));
  const signature = base64UrlDecodeToBuffer(segments[2]);
  return {
    header,
    payload,
    signature,
    signingInput: `${segments[0]}.${segments[1]}`,
  };
}

export function verifyEd25519Jwt({
  token,
  publicKeyPem,
  expectedTyp,
  expectedIssuer,
  expectedAudience,
  clockToleranceSeconds = 60,
  maxTokenAgeSeconds,
}) {
  const decoded = decodeJwtUnverified(token);
  if (decoded.header.alg !== "EdDSA") {
    throw new Error(`Unexpected JWT alg: ${String(decoded.header.alg)}`);
  }
  if (expectedTyp && decoded.header.typ !== expectedTyp) {
    throw new Error(`Unexpected JWT typ: ${String(decoded.header.typ)}`);
  }
  const keyObj = NodeCrypto.createPublicKey(publicKeyPem);
  const valid = NodeCrypto.verify(
    null,
    Buffer.from(decoded.signingInput, "utf8"),
    keyObj,
    decoded.signature,
  );
  if (!valid) {
    throw new Error("Invalid JWT signature");
  }
  const now = Math.floor(Date.now() / 1000);
  const { payload } = decoded;
  if (expectedIssuer && payload.iss !== expectedIssuer) {
    throw new Error(`Invalid JWT issuer: ${String(payload.iss)}`);
  }
  if (expectedAudience) {
    const audMatches = Array.isArray(payload.aud)
      ? payload.aud.includes(expectedAudience)
      : payload.aud === expectedAudience;
    if (!audMatches) {
      throw new Error(`Invalid JWT audience: ${String(payload.aud)}`);
    }
  }
  if (typeof payload.exp !== "number" || payload.exp + clockToleranceSeconds < now) {
    throw new Error("JWT expired");
  }
  if (typeof payload.iat === "number" && payload.iat - clockToleranceSeconds > now) {
    throw new Error("JWT issued in the future");
  }
  if (
    maxTokenAgeSeconds !== undefined &&
    (typeof payload.iat !== "number" ||
      now - payload.iat > maxTokenAgeSeconds + clockToleranceSeconds)
  ) {
    throw new Error("JWT exceeded max age");
  }
  return { header: decoded.header, payload };
}

/**
 * Verifies an RFC 9449 DPoP proof JWT signed with ES256 (IEEE P1363 raw r||s signature).
 */
export function verifyDpopProof({
  dpopHeader,
  expectedMethod,
  expectedUrl,
  accessToken,
  clockToleranceSeconds = 120,
}) {
  if (!dpopHeader || typeof dpopHeader !== "string") {
    throw new Error("missing_dpop_header");
  }
  const decoded = decodeJwtUnverified(dpopHeader.trim());
  const { header, payload } = decoded;
  if (header.typ !== "dpop+jwt") {
    throw new Error("invalid_dpop_typ");
  }
  if (header.alg !== "ES256") {
    throw new Error("invalid_dpop_alg");
  }
  if (
    !header.jwk ||
    typeof header.jwk !== "object" ||
    header.jwk.kty !== "EC" ||
    header.jwk.crv !== "P-256"
  ) {
    throw new Error("invalid_dpop_jwk");
  }
  const publicKey = NodeCrypto.createPublicKey({ key: header.jwk, format: "jwk" });
  const valid = NodeCrypto.verify(
    "sha256",
    Buffer.from(decoded.signingInput, "utf8"),
    { key: publicKey, dsaEncoding: "ieee-p1363" },
    decoded.signature,
  );
  if (!valid) {
    throw new Error("invalid_dpop_signature");
  }
  if (String(payload.htm || "").toUpperCase() !== expectedMethod.toUpperCase()) {
    throw new Error("invalid_dpop_htm");
  }
  const normalizeHtu = (u) => {
    const parsed = new URL(u);
    return `${parsed.origin}${parsed.pathname}`;
  };
  if (!payload.htu || normalizeHtu(payload.htu) !== normalizeHtu(expectedUrl)) {
    throw new Error("invalid_dpop_htu");
  }
  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.iat !== "number" || Math.abs(now - payload.iat) > clockToleranceSeconds) {
    throw new Error("invalid_dpop_iat");
  }
  if (typeof payload.jti !== "string" || payload.jti.trim().length === 0) {
    throw new Error("invalid_dpop_jti");
  }
  if (accessToken !== undefined) {
    const expectedAth = sha256Base64Url(accessToken);
    if (payload.ath !== expectedAth) {
      throw new Error("invalid_dpop_ath");
    }
  }
  const thumbprint = computeJwkThumbprint(header.jwk);
  return { thumbprint, jti: payload.jti, iat: payload.iat };
}

export function buildSignedKeyManifest({ privateKeyPem, publicKeyPem, issuer, generation = 1 }) {
  const jwk = exportPublicKeyJwk(publicKeyPem);
  const kid = computeJwkThumbprint(jwk);
  return signEd25519Jwt({
    privateKeyPem,
    typ: "t3-relay-key-manifest+jwt",
    kid,
    payload: {
      iss: issuer.replace(/\/+$/u, ""),
      gen: generation,
      keys: [{ kid, alg: "EdDSA", jwk }],
    },
  });
}
