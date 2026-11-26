import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { createStudentPassVerifier } from "../app/lib/studentPass.server.js";

test("verifies a signed StudyPerks pass for exactly one shop and challenge", async (t) => {
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const key = { ...await exportJWK(publicKey), kid: "local-test-key", alg: "ES256" };
  const server = createServer((request, response) => {
    assert.equal(request.url, "/.well-known/jwks.json");
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ keys: [key] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const issuer = `http://127.0.0.1:${server.address().port}`;
  const verify = createStudentPassVerifier(issuer);
  const shop = "sperks-devstore.myshopify.com";
  const nonce = "shopify-test-challenge-123";
  const subject = "a".repeat(64);
  const now = Math.floor(Date.now() / 1000);
  const sign = async (overrides = {}) => `${await new SignJWT({
    iss: issuer, aud: shop, nonce, sub: subject, student: true, iat: now, exp: now + 600,
    vct: "https://studyperks.me/credentials/student", ...overrides,
  }).setProtectedHeader({ alg: "ES256", kid: key.kid }).sign(privateKey)}~`;
  const pass = await sign();
  assert.deepEqual(await verify(pass, { shop, nonce }), { subject, expiresAt: new Date((now + 600) * 1000) });
  assert.equal(await verify(pass, { shop: "different.myshopify.com", nonce }), null);
  assert.equal(await verify(pass, { shop, nonce: "different-challenge-123" }), null);
  assert.equal(await verify(await sign({ iat: now - 600, exp: now - 30 }), { shop, nonce }), null);
  assert.equal(await verify(await sign({ student: false }), { shop, nonce }), null);
  assert.equal(await verify(await sign({ sub: "invalid-subject" }), { shop, nonce }), null);
  assert.equal(await verify(`${pass}unexpected-disclosure`, { shop, nonce }), null);
});
