import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify } from "jose";

const CREDENTIAL_TYPE = "https://studyperks.me/credentials/student";
const SHOP_DOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/;
const MAX_PASS_LIFETIME = 600;

// Create once per configured issuer so successive verifications share its key cache.
export function createStudentPassVerifier(issuer) {
  const url = new URL(issuer);
  const loopback = ["localhost", "127.0.0.1"].includes(url.hostname);
  if (url.origin !== issuer || (url.protocol !== "https:" && !(loopback && url.protocol === "http:"))) {
    throw new Error("Invalid StudyPerks issuer origin");
  }
  const keys = createRemoteJWKSet(new URL("/.well-known/jwks.json", url), { timeoutDuration: 5000 });

  return async function verifyPass(pass, { shop, nonce }) {
    if (typeof pass !== "string" || !pass || pass.length > 4096
      || typeof shop !== "string" || !SHOP_DOMAIN.test(shop)
      || typeof nonce !== "string" || !/^[!-~]{16,256}$/.test(nonce)) return null;

    const [jwt, ...trailing] = pass.split("~");
    if (trailing.some(Boolean)) return null;
    try {
      const header = decodeProtectedHeader(jwt);
      if (typeof header.kid !== "string" || !header.kid) return null;
      const { payload } = await jwtVerify(jwt, keys, {
        algorithms: ["ES256"],
        issuer,
        audience: shop,
        requiredClaims: ["iat", "exp", "sub"],
        clockTolerance: 5,
        maxTokenAge: MAX_PASS_LIFETIME,
      });
      if (payload.aud !== shop || payload.nonce !== nonce
        || payload.vct !== CREDENTIAL_TYPE || payload.student !== true
        || typeof payload.sub !== "string" || !/^[a-f0-9]{64}$/.test(payload.sub)
        || payload.exp <= payload.iat || payload.exp - payload.iat > MAX_PASS_LIFETIME) return null;
      return { subject: payload.sub, expiresAt: new Date(payload.exp * 1000) };
    } catch {
      return null;
    }
  };
}
