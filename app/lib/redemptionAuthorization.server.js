export async function verifyRedemptionAuthorization({ authorization, shop }) {
  const response = await fetch("https://www.studyperks.me/api/verify-redemption-session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ authorization, shop }),
    signal: AbortSignal.timeout(10000),
    redirect: "error",
  });
  if (response.status >= 500) throw new Error("StudyPerks verification unavailable");
  if (!response.ok) return null;
  const data = await response.json();
  return data.verified === true && data.eligible === true && typeof data.jti === "string" && data.jti
    ? { jti: data.jti, identityHash: data.identityHash }
    : null;
}
