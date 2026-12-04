document.addEventListener("DOMContentLoaded", () => {
  const activePassRedemptions = new Set();
  document.querySelectorAll(".studyperks-wrapper").forEach((wrapper) => {
  const btn = wrapper.querySelector("#studyperks-wallet-connect");
  if (!btn || wrapper.dataset.studyperksInitialized === "true") return;
  wrapper.dataset.studyperksInitialized = "true";
  const initialBadgeLabel = btn.getAttribute("aria-label");
  const tooltip = wrapper.querySelector("#studyperks-tooltip");
  const emailPrompt = wrapper.querySelector("#studyperks-email-prompt");
  const emailInput = wrapper.querySelector("#studyperks-email-input");
  const emailSubmit = wrapper.querySelector("#studyperks-email-submit");
  const emailMessage = wrapper.querySelector("#studyperks-email-message");
  const verifyLink = wrapper.querySelector("#studyperks-verify-link");
  const accountMenu = wrapper.querySelector("#studyperks-account-menu");
  const disconnectBtn = wrapper.querySelector("#studyperks-disconnect");
  const inlineDisconnectBtn = wrapper.querySelector("#studyperks-disconnect-inline");
  const toast = wrapper.querySelector("#studyperks-toast");
  // Keep interactive panels outside transformed or clipped theme sections.
  [emailPrompt, accountMenu, toast, tooltip].forEach((element) => {
    if (element) document.body.appendChild(element);
  });
  let applied = localStorage.getItem("studyperks_applied") === "true"
    && localStorage.getItem("studyperks_security_version") === "3";
  let busy = false;

  const shop = wrapper?.dataset.shop;
  const passStorageKey = "studyperks_pass_flow";
  const passReferenceKey = "studyperks_pass_reference";
  const passReceiptKey = "studyperks_pass_receipt";
  const badgePilotRequested = shop === "sperks-devstore.myshopify.com"
    && new URLSearchParams(window.location.search).get("studyperks_badge_pilot") === "1";
  const passPilotUrl = wrapper.dataset.passPilotUrl
    || (badgePilotRequested ? "https://storefront-badge-production.up.railway.app" : null);
  const usePassPilot = Boolean(passPilotUrl);
  if (usePassPilot) {
    wrapper.classList.add("studyperks-wrapper--pass-pilot");
    const message = wrapper.querySelector(".studyperks-applied-message");
    if (message) message.textContent = "Student verified";
    const accountStatus = accountMenu?.querySelector(".studyperks-account-menu__status");
    if (accountStatus) accountStatus.hidden = true;
  }
  let passPopup;
  let passEmailHandoff;
  let passCartTimer;
  let passVerified = false;
  const defaultTooltipText = () => tooltip?.dataset.defaultText || "Student discount — click to claim";

  function positionFloating(element, width = 240) {
    if (!element) return;
    const rect = btn.getBoundingClientRect();
    const viewport = window.visualViewport;
    const viewportWidth = viewport?.width ?? window.innerWidth;
    const viewportHeight = viewport?.height ?? window.innerHeight;
    const x = viewport?.offsetLeft ?? 0;
    const y = viewport?.offsetTop ?? 0;
    const panel = element === emailPrompt || element === accountMenu;
    if (panel) {
      element.style.maxWidth = `${Math.max(0, viewportWidth - 16)}px`;
      element.style.maxHeight = `${Math.max(0, viewportHeight - 16)}px`;
    }
    const bounds = element.getBoundingClientRect();
    const actualWidth = bounds.width || width;
    const mobile = panel && window.innerWidth <= 600;
    const left = mobile
      ? x + (viewportWidth - actualWidth) / 2
      : Math.max(x + 8, Math.min(rect.left, x + viewportWidth - actualWidth - 8));
    const top = mobile
      ? y + (viewportHeight - bounds.height) / 2
      : Math.max(y + 8, Math.min(rect.bottom + 8, y + viewportHeight - bounds.height - 8));
    element.style.top = `${Math.round(top)}px`;
    element.style.left = `${Math.round(left)}px`;
  }
  function hideEmailPrompt() {
    emailPrompt?.classList.remove("studyperks-email-prompt--visible");
    wrapper?.classList.remove("studyperks-prompt-open");
  }
  function hideTooltip() {
    tooltip?.classList.remove("studyperks-tooltip--visible");
  }
  function showTooltip() {
    if (applied || passVerified || emailPrompt?.classList.contains("studyperks-email-prompt--visible")) return;
    tooltip?.classList.add("studyperks-tooltip--visible");
    positionFloating(tooltip);
  }
  function showEmailPrompt(message) {
    hideTooltip();
    emailPrompt?.classList.add("studyperks-email-prompt--visible");
    wrapper?.classList.add("studyperks-prompt-open");
    if (message && emailMessage) {
      emailMessage.textContent = message;
      emailMessage.classList.add("studyperks-email-prompt__message--visible");
    }
    verifyLink?.classList.add("studyperks-email-prompt__link--visible");
    positionFloating(emailPrompt, 300);
    emailInput?.focus({ preventScroll: true });
  }
  function setAppliedState(broadcast = true) {
    applied = true;
    busy = false;
    localStorage.setItem("studyperks_applied", "true");
    localStorage.setItem("studyperks_security_version", "3");
    btn.disabled = false;
    btn.classList.add("studyperks-badge--applied");
    wrapper?.classList.add("studyperks-wrapper--applied");
    btn.setAttribute("aria-label", "StudyPerks — student discount applied, click to manage");
    hideEmailPrompt();
    if (tooltip) tooltip.classList.add("studyperks-tooltip--hidden");
    if (toast && !sessionStorage.getItem("studyperks_toast_shown")) {
      sessionStorage.setItem("studyperks_toast_shown", "true");
      toast.classList.add("studyperks-toast--visible");
      setTimeout(() => toast.classList.remove("studyperks-toast--visible"), 9000);
    }
    if (broadcast) window.dispatchEvent(new CustomEvent("studyperks:badge-state", { detail: { applied: true } }));
  }
  function clearState(broadcast = false) {
    applied = false;
    busy = false;
    localStorage.removeItem("studyperks_applied");
    localStorage.removeItem("studyperks_security_version");
    localStorage.removeItem("studyperks_wallet");
    btn.disabled = false;
    btn.classList.remove("studyperks-badge--applied");
    wrapper?.classList.remove("studyperks-wrapper--applied");
    accountMenu?.classList.remove("studyperks-account-menu--visible");
    if (tooltip) {
      tooltip.classList.remove("studyperks-tooltip--hidden");
      tooltip.textContent = defaultTooltipText();
    }
    if (broadcast) window.dispatchEvent(new CustomEvent("studyperks:badge-state", { detail: { applied: false } }));
  }

  async function claimDiscountCode(authorization) {
    if (!shop || !authorization) return null;
    const response = await fetch("https://app.studyperks.me/discount-code", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ shop, authorization }),
    });
    if (!response.ok) return null;
    return (await response.json()).code || null;
  }
  async function applyDiscountToCart(code) {
    const cartRoot = window.Shopify?.routes?.root || "/";
    try {
      const response = await fetch(`${cartRoot}cart/update.js`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ discount: code }),
      });
      if (!response.ok) return false;
      const cart = await response.json();
      return Boolean(cart && typeof cart === "object" && !cart.status);
    } catch {
      return false;
    }
  }

  async function requestStudentPass(operation, body) {
    const api = new URL(passPilotUrl);
    if (api.protocol !== "https:" || api.username || api.password) throw new Error("Invalid pilot URL");
    return fetch(new URL(`/student-pass/${operation}`, api.origin), {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify(body),
    });
  }

  function showPassVerified(status) {
    passVerified = true;
    hideTooltip();
    btn.classList.add("studyperks-badge--applied");
    btn.setAttribute("aria-label", "StudyPerks — student status verified");
    wrapper.classList.add("studyperks-wrapper--applied");
    if (status) {
      status.textContent = "";
      status.hidden = true;
    }
  }

  function announcePassState(verified) {
    window.dispatchEvent(new CustomEvent("studyperks:pass-state", { detail: { shop, verified } }));
  }

  function clearPassVerified() {
    clearTimeout(passCartTimer);
    passVerified = false;
    btn.classList.remove("studyperks-badge--applied");
    wrapper.classList.remove("studyperks-wrapper--applied");
    accountMenu?.classList.remove("studyperks-account-menu--visible");
    if (initialBadgeLabel) btn.setAttribute("aria-label", initialBadgeLabel);
    else btn.removeAttribute("aria-label");
  }

  async function readPassCart() {
    const root = window.Shopify?.routes?.root || "/";
    const response = await fetch(`${root}cart.js`, { credentials: "same-origin", cache: "no-store" });
    if (!response.ok) throw new Error("Could not read the cart");
    return response.json();
  }

  async function refreshVerifiedCart() {
    const root = window.Shopify?.routes?.root || "/";
    const footer = document.querySelector("#main-cart-footer[data-id]");
    try {
      // Saving the verification metafield alone does not run Shopify's discount Function.
      const response = await fetch(`${root}cart/update.js`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ updates: {} }),
      });
      if (!response.ok) return;
      const cart = await response.json();
      if (typeof publish === "function" && typeof PUB_SUB_EVENTS !== "undefined" && PUB_SUB_EVENTS.cartUpdate) {
        await publish(PUB_SUB_EVENTS.cartUpdate, { source: "studyperks", cartData: cart });
      }
      if (footer?.dataset.id) {
        const url = new URL(window.location.href);
        url.searchParams.set("section_id", footer.dataset.id);
        const section = await fetch(url, { credentials: "same-origin", cache: "no-store" });
        if (!section.ok) return;
        const fresh = new DOMParser().parseFromString(await section.text(), "text/html").querySelector("#main-cart-footer .js-contents");
        const current = footer.querySelector(".js-contents");
        if (fresh && current) current.replaceChildren(...fresh.childNodes);
      }
    } catch {
      // The authorized cart can still recalculate at checkout.
    }
  }

  async function passCartFingerprint(token) {
    if (!token) return null;
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    return btoa(String.fromCharCode(...new Uint8Array(hash)));
  }

  async function disconnectPass() {
    if (busy) return;
    busy = true;
    try {
      const receipt = JSON.parse(sessionStorage.getItem(passReceiptKey) || "null");
      if (receipt) {
        const { token: cartToken } = await readPassCart();
        if (await passCartFingerprint(cartToken) === receipt.cart) {
          const response = await requestStudentPass("disconnect", {
            reference: receipt.reference, binding: receipt.binding, cartToken,
          });
          if (!response.ok) throw new Error("Could not disconnect");
        }
      }
      sessionStorage.removeItem(passReceiptKey);
      sessionStorage.removeItem(passStorageKey);
      sessionStorage.removeItem(passReferenceKey);
      const status = wrapper.querySelector("[data-pass-test-status]");
      if (status) {
        status.textContent = "";
        status.hidden = true;
      }
      announcePassState(false);
    } catch {
      showEmailPrompt("StudyPerks could not disconnect. Please try again.");
    } finally {
      busy = false;
    }
  }

  async function runStudentPass({ reference = null, sameTab = false, email = "" } = {}) {
    if (busy || (reference && activePassRedemptions.has(reference))) return;
    if (reference) activePassRedemptions.add(reference);
    busy = true;
    btn.disabled = true;
    if (!reference && !sameTab && !/Instagram|FBAN|FBAV|FB_IAB|TikTok|BytedanceWebview/i.test(navigator.userAgent)) {
      if (passPopup && !passPopup.closed) {
        passPopup.focus();
        busy = false;
        btn.disabled = false;
        return;
      }
      passPopup = window.open("about:blank", "_blank", "popup=yes,width=410,height=540");
    }
    let status = wrapper.querySelector("[data-pass-test-status]");
    if (!status) {
      status = document.createElement("p");
      status.dataset.passTestStatus = "";
      status.className = "studyperks-pass-status";
      status.setAttribute("role", "status");
      status.hidden = true;
      wrapper.append(status);
    }
    try {
      if (!reference && !sameTab && !passPopup) {
        const continueButton = document.createElement("button");
        continueButton.type = "button";
        continueButton.textContent = "Continue in this tab";
        continueButton.addEventListener("click", () => runStudentPass({ sameTab: true }));
        status.replaceChildren(continueButton);
        status.hidden = false;
        return;
      }
      const { token: cartToken, item_count: itemCount } = await readPassCart();
      if (reference) {
        const binding = sessionStorage.getItem(passStorageKey);
        if (!binding) throw new Error("Missing browser binding");
        const pending = JSON.parse(sessionStorage.getItem(passReferenceKey) || "null");
        const expiresAt = pending?.reference === reference ? pending.expiresAt : Date.now() + 5 * 60 * 1000;
        if (expiresAt <= Date.now()) {
          sessionStorage.removeItem(passReferenceKey);
          throw new Error("Student verification expired.");
        }
        if (!cartToken || !itemCount) {
          sessionStorage.setItem(passReferenceKey, JSON.stringify({ reference, expiresAt }));
          announcePassState(true);
          clearTimeout(passCartTimer);
          passCartTimer = setTimeout(() => runStudentPass({ reference }), 2000);
          return;
        }
        const response = await requestStudentPass("resume", { reference, binding, cartToken });
        if (!response.ok) throw new Error("Could not redeem student pass");
        const { authorized } = await response.json();
        if (authorized !== true) throw new Error("Could not authorize the cart");
        sessionStorage.setItem(passReceiptKey, JSON.stringify({
          reference, binding, cart: await passCartFingerprint(cartToken),
        }));
        sessionStorage.removeItem(passStorageKey);
        sessionStorage.removeItem(passReferenceKey);
        clearTimeout(passCartTimer);
        announcePassState(true);
        await refreshVerifiedCart();
        return;
      }

      const bytes = crypto.getRandomValues(new Uint8Array(32));
      const binding = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      clearTimeout(passCartTimer);
      sessionStorage.removeItem(passReferenceKey);
      sessionStorage.setItem(passStorageKey, binding);
      const response = await requestStudentPass("start", {
        shop, binding, cartToken: itemCount ? cartToken : null,
        popup: Boolean(passPopup), returnUrl: window.location.href,
      });
      if (!response.ok) throw new Error("Could not start student verification");
      const { url, expiresAt } = await response.json();
      if (passPopup) {
        const popup = passPopup;
        const issuerUrl = new URL(url);
        passEmailHandoff = {
          email,
          origin: issuerUrl.origin,
          flowId: issuerUrl.searchParams.get("flowId"),
        };
        issuerUrl.searchParams.set("storefrontOrigin", window.location.origin);
        passPopup.location.replace(issuerUrl.href);
        const remaining = Date.parse(expiresAt) - Date.now();
        if (remaining > 0) setTimeout(() => {
          if (passPopup !== popup) return;
          passPopup = null;
          passEmailHandoff = null;
          if (!popup.closed) popup.close();
          status.textContent = "Verification expired. Click the StudyPerks badge to start again.";
          status.hidden = false;
        }, remaining);
      }
      else window.location.assign(url);
      hideEmailPrompt();
      status.textContent = "";
      status.hidden = true;
    } catch {
      if (!reference) {
        passEmailHandoff = null;
        if (passPopup) {
          try {
            passPopup.document.title = "StudyPerks";
            passPopup.document.body.textContent = "StudyPerks couldn’t open sign-in. Close this window and try the badge again.";
          } catch {}
        }
      } else {
        sessionStorage.removeItem(passReferenceKey);
        announcePassState(false);
      }
      status.textContent = "StudyPerks verification could not finish. Start again from the badge.";
      status.hidden = false;
    } finally {
      if (reference) activePassRedemptions.delete(reference);
      busy = false;
      btn.disabled = false;
    }
  }
  async function applyAuthorization(authorization) {
    if (busy) return;
    busy = true;
    btn.disabled = true;
    if (tooltip) tooltip.textContent = "Applying discount...";
    const code = await claimDiscountCode(authorization);
    if (!code) {
      clearState();
      showEmailPrompt("We couldn't verify this request. Please try again.");
      return;
    }
    const appliedWithoutReload = await applyDiscountToCart(code);
    if (!appliedWithoutReload) {
      window.location.href = `/discount/${code}?redirect=${encodeURIComponent(window.location.pathname + window.location.search)}`;
      return;
    }
    setAppliedState();
  }

  async function openStudyPerks(email = "") {
    if (busy || !shop) return;
    busy = true;
    // Open synchronously on the click so browser popup protection does not
    // block the secure first-party Privy window.
    const width = 390;
    const height = 300;
    const left = Math.max(0, window.screenX + (window.outerWidth - width) / 2);
    const top = Math.max(0, window.screenY + (window.outerHeight - height) / 2);
    const popup = window.open("about:blank", "studyperks-connect", `popup=yes,width=${width},height=${height},left=${left},top=${top}`);
    if (!popup) {
      busy = false;
      showEmailPrompt("Please allow the StudyPerks sign-in window to continue.");
      return;
    }
    window.__studyPerksActiveAuthorizationHandler = (authorization) => {
      busy = false;
      applyAuthorization(authorization);
    };
    try {
      const response = await fetch("https://app.studyperks.me/redemption-start", {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: JSON.stringify({ shop, origin: window.location.origin }),
      });
      if (!response.ok) throw new Error("start failed");
      const data = await response.json();
      const url = new URL(data.url);
      if (email) url.searchParams.set("email", email);
      popup.location.replace(url.toString());
      hideEmailPrompt();
    } catch {
      window.__studyPerksActiveAuthorizationHandler = null;
      popup.close();
      busy = false;
      showEmailPrompt("StudyPerks could not start securely. Please try again.");
    }
  }

  window.addEventListener("message", (event) => {
    if (usePassPilot && passPopup && event.source === passPopup
      && passEmailHandoff?.flowId && event.origin === passEmailHandoff.origin
      && event.data?.type === "studyperks_student_signin_ready"
      && event.data.flowId === passEmailHandoff.flowId) {
      const { email, origin, flowId } = passEmailHandoff;
      passEmailHandoff = null;
      if (email) passPopup.postMessage({ type: "studyperks_student_signin_email", flowId, email }, origin);
      return;
    }
    if (passPilotUrl && passPopup && event.source === passPopup
      && event.origin === new URL(passPilotUrl).origin && event.data?.type === "studyperks_student_verified") {
      passPopup = null;
      passEmailHandoff = null;
      const { reference } = event.data;
      if (typeof reference === "string" && /^[A-Za-z0-9_-]{43}$/.test(reference)) runStudentPass({ reference });
      return;
    }
    if (event.origin !== "https://www.studyperks.me") return;
    if (event.data?.type !== "studyperks_redemption_authorization") return;
    if (typeof event.data.authorization !== "string") return;
    // Route the one-use grant only to the badge that opened the popup. Multiple
    // badge placements must not race to redeem the same authorization.
    const handler = window.__studyPerksActiveAuthorizationHandler;
    if (typeof handler !== "function") return;
    window.__studyPerksActiveAuthorizationHandler = null;
    handler(event.data.authorization);
  });

  window.addEventListener("studyperks:badge-state", (event) => {
    if (event.detail?.applied) setAppliedState(false);
    else if (event.detail?.applied === false) clearState(false);
  });

  function submitEmailPrompt() {
    const email = emailInput?.value.trim() || "";
    if (!usePassPilot) return openStudyPerks(email);
    if (!email || !emailInput.checkValidity()) {
      showEmailPrompt("Enter your email address.");
      return;
    }
    return runStudentPass({ email });
  }

  emailSubmit?.addEventListener("click", submitEmailPrompt);
  emailInput?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") submitEmailPrompt();
  });
  const disconnect = usePassPilot ? disconnectPass : () => clearState(true);
  disconnectBtn?.addEventListener("click", disconnect);
  inlineDisconnectBtn?.addEventListener("click", disconnect);
  document.addEventListener("click", (event) => {
    if (!btn.contains(event.target) && !emailPrompt?.contains(event.target)) hideEmailPrompt();
    if (!btn.contains(event.target) && !accountMenu?.contains(event.target)) accountMenu?.classList.remove("studyperks-account-menu--visible");
  });
  btn.addEventListener("mouseenter", showTooltip);
  btn.addEventListener("mouseleave", hideTooltip);
  btn.addEventListener("focus", showTooltip);
  btn.addEventListener("blur", hideTooltip);
  function repositionPanels() {
    if (tooltip?.classList.contains("studyperks-tooltip--visible")) positionFloating(tooltip);
    if (emailPrompt?.classList.contains("studyperks-email-prompt--visible")) positionFloating(emailPrompt, 300);
    if (accountMenu?.classList.contains("studyperks-account-menu--visible")) positionFloating(accountMenu, 220);
  }
  window.addEventListener("resize", repositionPanels);
  window.addEventListener("scroll", repositionPanels, { passive: true });
  window.visualViewport?.addEventListener("resize", repositionPanels);
  window.visualViewport?.addEventListener("scroll", repositionPanels);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      hideTooltip();
      hideEmailPrompt();
      accountMenu?.classList.remove("studyperks-account-menu--visible");
    }
  });

  if (applied) setAppliedState();
  else clearState();

  if (usePassPilot) {
    window.addEventListener("studyperks:pass-state", (event) => {
      if (event.detail?.shop !== shop) return;
      if (event.detail.verified) showPassVerified(wrapper.querySelector("[data-pass-test-status]"));
      else clearPassVerified();
    });
    if (typeof subscribe === "function" && typeof PUB_SUB_EVENTS !== "undefined" && PUB_SUB_EVENTS.cartUpdate) {
      subscribe(PUB_SUB_EVENTS.cartUpdate, () => {
        const pending = JSON.parse(sessionStorage.getItem(passReferenceKey) || "null");
        if (pending?.reference) return runStudentPass({ reference: pending.reference });
      });
    }
    const current = new URL(window.location.href);
    const reference = current.searchParams.get("studyperks_flow");
    if (reference) {
      current.searchParams.delete("studyperks_flow");
      window.history.replaceState(window.history.state, "", current);
      runStudentPass({ reference });
    } else {
      const pending = JSON.parse(sessionStorage.getItem(passReferenceKey) || "null");
      if (pending?.reference) runStudentPass({ reference: pending.reference });
      else {
        const receipt = JSON.parse(sessionStorage.getItem(passReceiptKey) || "null");
        if (receipt) readPassCart().then(async ({ token }) => {
          if (await passCartFingerprint(token) === receipt.cart) showPassVerified();
        }).catch(() => {});
      }
    }
  }

  btn.addEventListener("click", async () => {
    if (usePassPilot) {
      if (passVerified) {
        accountMenu?.classList.add("studyperks-account-menu--visible");
        positionFloating(accountMenu, 220);
        return;
      }
      showEmailPrompt("Enter your student email to receive your student discount.");
      return;
    }
    if (shop === "sperks-devstore.myshopify.com"
      && new URLSearchParams(window.location.search).get("studyperks_pass_test") === "1") {
      let message = wrapper.querySelector("[data-pass-test-status]");
      if (!message) {
        message = document.createElement("p");
        message.dataset.passTestStatus = "";
        message.setAttribute("role", "status");
        wrapper.append(message);
      }
      message.textContent = "";
      btn.disabled = true;
      try {
        const root = window.Shopify?.routes?.root || "/";
        const response = await fetch(`${root}cart.js`, { credentials: "same-origin", cache: "no-store" });
        if (!response.ok) throw new Error("Could not read the cart");
        const cart = await response.json();
        if (!cart.items?.length) {
          message.textContent = "Add a product to your cart before testing the student discount.";
          return;
        }
        if (cart.items.length > 20 || Object.values(cart.attributes || {}).some(Boolean)
          || cart.note || cart.discount_codes?.length || cart.cart_level_discount_applications?.length
          || cart.items.some((item) => item.selling_plan_allocation
            || item.line_level_discount_allocations?.length || Object.keys(item.properties || {}).length)) {
          message.textContent = "Use a cart without discount codes or custom items for this test.";
          return;
        }
        const lines = cart.items.map(({ variant_id, quantity }) => ({ variantId: String(variant_id), quantity }));
        const launcher = new URL("http://localhost:8787/");
        launcher.hash = new URLSearchParams({ cart: JSON.stringify(lines) }).toString();
        window.location.assign(launcher);
      } catch {
        message.textContent = "Couldn't verify right now, please try again.";
      } finally {
        btn.disabled = false;
      }
      return;
    }
    if (applied) {
      accountMenu?.classList.add("studyperks-account-menu--visible");
      positionFloating(accountMenu, 220);
      return;
    }
    // Start with the small inline prompt so students understand what is
    // happening. Submitting it opens the secure StudyPerks window. The server
    // still requires a verified StudyPerks session; email alone never
    // grants a discount.
    showEmailPrompt("Enter your student email to receive your student discount.");
  });
  });
});
