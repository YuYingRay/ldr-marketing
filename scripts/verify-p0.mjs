import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import {
  STORAGE_KEY,
  TTL_MS,
  captureAttribution,
  rewriteAppUrl,
  rewriteAllAppLinks,
} from "../src/lib/attribution.ts";

const ROOT = process.cwd();
const DIST = path.join(ROOT, "dist");

function createMockStorage(options = {}) {
  const map = new Map();
  return {
    getItem(key) {
      if (options.throwOnRead) throw new Error("SecurityError: storage disabled");
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      if (options.throwOnWrite) throw new Error("QuotaExceededError: private mode");
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    _dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

function createFakeAnchor(href, attrs = {}) {
  const map = new Map([["href", href], ...Object.entries(attrs)]);
  return {
    getAttribute(name) {
      return map.has(name) ? map.get(name) : null;
    },
    setAttribute(name, value) {
      map.set(name, String(value));
    },
  };
}

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

// ============================================================================
// 1. Attribution logic & cross-subdomain CTA passthrough tests
// ============================================================================

test("External UTM + affiliate_code + external referrer passthrough without ldr-website override", () => {
  const storage = createMockStorage();
  const now = Date.UTC(2026, 11, 28, 10, 0, 0);

  const attr = captureAttribution({
    href: "https://www.ldr-design.com/?utm_source=test&utm_medium=directory&utm_campaign=launch&utm_content=hero_card&utm_term=lighting+ai&affiliate_code=demo",
    referrer: "https://www.producthunt.com/posts/ldr-lighting?ref=badge",
    storage,
    now,
  });

  assert.ok(attr, "attribution should be captured");
  assert.equal(attr.utm_source, "test");
  assert.equal(attr.utm_medium, "directory");
  assert.equal(attr.utm_campaign, "launch");
  assert.equal(attr.utm_content, "hero_card");
  assert.equal(attr.utm_term, "lighting_ai");
  assert.equal(attr.affiliate_code, "demo");
  assert.equal(attr.init_ref, "producthunt.com");
  assert.equal(attr.expiresAt, now + TTL_MS);

  const navAnchor = createFakeAnchor(
    "https://app.ldr-design.com/?lng=en&utm_source=ldr-website&utm_medium=cta&cta_pos=nav",
    { rel: "noopener", target: "_blank" }
  );
  const vercelAnchor = createFakeAnchor(
    "https://ldr-app.vercel.app/pricing?lng=de&utm_source=ldr-website&utm_medium=cta&cta_pos=pricing-pro"
  );
  const externalAnchor = createFakeAnchor("https://www.youtube.com/@ldr", {
    rel: "noopener noreferrer",
  });

  const root = {
    querySelectorAll() {
      return [navAnchor, vercelAnchor, externalAnchor];
    },
  };

  const count = rewriteAllAppLinks(root, attr, "https://www.ldr-design.com/");
  assert.equal(count, 2);

  const navUrl = new URL(navAnchor.getAttribute("href"));
  assert.equal(navUrl.searchParams.get("lng"), "en");
  assert.equal(navUrl.searchParams.get("utm_source"), "test");
  assert.equal(navUrl.searchParams.get("utm_medium"), "directory");
  assert.equal(navUrl.searchParams.get("utm_campaign"), "launch");
  assert.equal(navUrl.searchParams.get("utm_content"), "hero_card");
  assert.equal(navUrl.searchParams.get("utm_term"), "lighting_ai");
  assert.equal(navUrl.searchParams.get("affiliate_code"), "demo");
  assert.equal(navUrl.searchParams.get("cta_pos"), "nav");
  assert.equal(navUrl.searchParams.get("init_ref"), "producthunt.com");
  assert.equal(navAnchor.getAttribute("rel"), "noopener");

  const vercelUrl = new URL(vercelAnchor.getAttribute("href"));
  assert.equal(vercelUrl.searchParams.get("lng"), "de");
  assert.equal(vercelUrl.searchParams.get("utm_source"), "test");
  assert.equal(vercelUrl.searchParams.get("affiliate_code"), "demo");
  assert.equal(vercelUrl.searchParams.get("cta_pos"), "pricing-pro");

  assert.equal(externalAnchor.getAttribute("href"), "https://www.youtube.com/@ldr");
  assert.equal(externalAnchor.getAttribute("rel"), "noopener noreferrer");
});

test("Direct visit without external UTM falls back to ldr-website / cta with cta_pos", () => {
  const storage = createMockStorage();
  const attr = captureAttribution({
    href: "https://www.ldr-design.com/",
    referrer: "",
    storage,
  });

  assert.equal(attr, null);
  assert.equal(storage.getItem(STORAGE_KEY), null);

  const heroHref = rewriteAppUrl(
    "https://app.ldr-design.com/?lng=en&utm_source=ldr-website&utm_medium=cta&cta_pos=hero",
    attr
  );
  const heroUrl = new URL(heroHref);
  assert.equal(heroUrl.searchParams.get("lng"), "en");
  assert.equal(heroUrl.searchParams.get("utm_source"), "ldr-website");
  assert.equal(heroUrl.searchParams.get("utm_medium"), "cta");
  assert.equal(heroUrl.searchParams.get("cta_pos"), "hero");
  assert.equal(heroUrl.searchParams.get("utm_campaign"), null);
  assert.equal(heroUrl.searchParams.get("affiliate_code"), null);
  assert.equal(heroUrl.searchParams.get("init_ref"), null);

  const bareBlogHref = rewriteAppUrl("https://app.ldr-design.com", attr);
  const bareBlogUrl = new URL(bareBlogHref);
  assert.equal(bareBlogUrl.searchParams.get("utm_source"), "ldr-website");
  assert.equal(bareBlogUrl.searchParams.get("utm_medium"), "cta");
});

test("Internal navigation without query params preserves stored UTM, affiliate_code, and init_ref", () => {
  const storage = createMockStorage();
  const t0 = Date.UTC(2026, 11, 28, 10, 0, 0);

  captureAttribution({
    href: "https://www.ldr-design.com/?utm_source=test&utm_medium=directory&utm_campaign=launch&affiliate_code=demo",
    referrer: "https://www.google.com/search?q=ai+lighting+rendering",
    storage,
    now: t0,
  });

  // Navigate internally to /zh/pricing/ with no query params and self referrer
  const attrOnPricing = captureAttribution({
    href: "https://www.ldr-design.com/zh/pricing/",
    referrer: "https://www.ldr-design.com/",
    storage,
    now: t0 + 60_000,
  });

  assert.ok(attrOnPricing);
  assert.equal(attrOnPricing.utm_source, "test");
  assert.equal(attrOnPricing.utm_medium, "directory");
  assert.equal(attrOnPricing.utm_campaign, "launch");
  assert.equal(attrOnPricing.affiliate_code, "demo");
  assert.equal(attrOnPricing.init_ref, "google.com");

  const pricingHref = rewriteAppUrl(
    "https://app.ldr-design.com/pricing?lng=zh&utm_source=ldr-website&utm_medium=cta&cta_pos=pricing-pro",
    attrOnPricing
  );
  const pricingUrl = new URL(pricingHref);
  assert.equal(pricingUrl.searchParams.get("lng"), "zh");
  assert.equal(pricingUrl.searchParams.get("utm_source"), "test");
  assert.equal(pricingUrl.searchParams.get("utm_medium"), "directory");
  assert.equal(pricingUrl.searchParams.get("utm_campaign"), "launch");
  assert.equal(pricingUrl.searchParams.get("affiliate_code"), "demo");
  assert.equal(pricingUrl.searchParams.get("init_ref"), "google.com");
  assert.equal(pricingUrl.searchParams.get("cta_pos"), "pricing-pro");
});

test("ref/via normalize to affiliate_code, new external UTM updates cleanly, first init_ref preserved", () => {
  const storage = createMockStorage();
  const t0 = Date.UTC(2026, 11, 1, 0, 0, 0);

  const a1 = captureAttribution({
    href: "https://www.ldr-design.com/?ref=KOL_Alpha&utm_source=google&utm_medium=organic&utm_content=old_slot",
    referrer: "https://www.google.com/",
    storage,
    now: t0,
  });
  assert.equal(a1?.affiliate_code, "KOL_Alpha");
  assert.equal(a1?.init_ref, "google.com");

  // New external campaign + via param later
  const a2 = captureAttribution({
    href: "https://www.ldr-design.com/use-cases/architectural-lighting/?via=partner-2&utm_source=youtube&utm_medium=video&utm_campaign=review",
    referrer: "https://www.youtube.com/watch?v=123",
    storage,
    now: t0 + 86_400_000,
  });
  assert.equal(a2?.utm_source, "youtube");
  assert.equal(a2?.utm_medium, "video");
  assert.equal(a2?.utm_campaign, "review");
  assert.equal(a2?.utm_content, undefined, "stale utm_content from previous campaign should not leak");
  assert.equal(a2?.affiliate_code, "partner-2");
  assert.equal(a2?.init_ref, "google.com", "first external referrer must be preserved");

  // Self-referential utm_source=ldr-website in URL must not overwrite external UTM
  const a3 = captureAttribution({
    href: "https://www.ldr-design.com/?utm_source=ldr-website&utm_medium=cta",
    referrer: "https://www.ldr-design.com/pricing/",
    storage,
    now: t0 + 2 * 86_400_000,
  });
  assert.equal(a3?.utm_source, "youtube");
});

test("60-day TTL expiration, PII email filtering, legacy utm_campaign extraction, privacy-mode safety", () => {
  const storage = createMockStorage();
  const t0 = Date.UTC(2026, 0, 1, 0, 0, 0);

  captureAttribution({
    href: "https://www.ldr-design.com/?utm_source=bing&affiliate_code=exp_test",
    referrer: "https://www.bing.com/",
    storage,
    now: t0,
  });

  // After 60 days + 1ms, expired
  const expired = captureAttribution({
    href: "https://www.ldr-design.com/",
    referrer: "",
    storage,
    now: t0 + TTL_MS + 1,
  });
  assert.equal(expired, null);

  // Email-like values are dropped
  const pii = captureAttribution({
    href: "https://www.ldr-design.com/?utm_source=alice@example.com&affiliate_code=bob%40corp.com",
    referrer: "",
    storage: createMockStorage(),
    now: t0,
  });
  assert.equal(pii, null);

  // Legacy utm_campaign on ldr-website link is migrated to cta_pos
  const legacyHref = rewriteAppUrl(
    "https://app.ldr-design.com/?lng=ja&utm_source=ldr-website&utm_medium=cta&utm_campaign=cta-banner",
    { v: 1, utm_source: "x", utm_medium: "social", capturedAt: t0, expiresAt: t0 + TTL_MS }
  );
  const legacyUrl = new URL(legacyHref);
  assert.equal(legacyUrl.searchParams.get("utm_source"), "x");
  assert.equal(legacyUrl.searchParams.get("utm_medium"), "social");
  assert.equal(legacyUrl.searchParams.get("utm_campaign"), null);
  assert.equal(legacyUrl.searchParams.get("cta_pos"), "cta-banner");
  assert.equal(legacyUrl.searchParams.get("lng"), "ja");

  // Privacy mode throwing localStorage still returns in-memory attribution for current page
  const privateStorage = createMockStorage({ throwOnRead: true, throwOnWrite: true });
  const privateAttr = captureAttribution({
    href: "https://www.ldr-design.com/?utm_source=reddit&affiliate_code=priv1",
    referrer: "https://www.reddit.com/r/lightingdesign/",
    storage: privateStorage,
    now: t0,
  });
  assert.equal(privateAttr?.utm_source, "reddit");
  assert.equal(privateAttr?.affiliate_code, "priv1");
  assert.equal(privateAttr?.init_ref, "reddit.com");
});

// ============================================================================
// 2. Build artifact & config verification
// ============================================================================

test("vercel.json configures 301 redirect from /sitemap.xml to /sitemap-index.xml", () => {
  const vercelCfg = JSON.parse(fs.readFileSync(path.join(ROOT, "vercel.json"), "utf8"));
  assert.equal(vercelCfg.trailingSlash, true);
  assert.ok(Array.isArray(vercelCfg.redirects), "vercel.json should have redirects array");
  const rule = vercelCfg.redirects.find(
    (r) => r.source === "/sitemap.xml" && r.destination === "/sitemap-index.xml"
  );
  assert.ok(rule, "Missing /sitemap.xml -> /sitemap-index.xml redirect");
  assert.equal(rule.statusCode, 301);
});

test("dist/llms.txt and dist/sitemap-index.xml exist with accurate content", () => {
  const llmsPath = path.join(DIST, "llms.txt");
  assert.ok(fs.existsSync(llmsPath), "dist/llms.txt must exist");
  const llms = fs.readFileSync(llmsPath, "utf8");
  assert.ok(llms.trim().length > 500, "dist/llms.txt must be non-empty");
  for (const token of [
    "LDR — AI Lighting Design Rendering",
    "https://www.ldr-design.com",
    "https://app.ldr-design.com",
    "/zh/",
    "/ja/",
    "/ko/",
    "/de/",
    "/ar/",
    "/tr/",
    "$0",
    "$9",
    "$59",
    "$99",
    "$129",
    "$249",
    "$299",
  ]) {
    assert.ok(llms.includes(token), `dist/llms.txt missing expected token: ${token}`);
  }
  assert.ok(fs.existsSync(path.join(DIST, "sitemap-index.xml")), "dist/sitemap-index.xml must exist");
});

test("All 7 pricing HTML pages contain valid FAQPage JSON-LD (8 Q&As) and cta_pos links", () => {
  const pricingTargets = [
    { lang: "en", file: path.join(DIST, "pricing", "index.html") },
    { lang: "zh", file: path.join(DIST, "zh", "pricing", "index.html") },
    { lang: "ja", file: path.join(DIST, "ja", "pricing", "index.html") },
    { lang: "ko", file: path.join(DIST, "ko", "pricing", "index.html") },
    { lang: "de", file: path.join(DIST, "de", "pricing", "index.html") },
    { lang: "ar", file: path.join(DIST, "ar", "pricing", "index.html") },
    { lang: "tr", file: path.join(DIST, "tr", "pricing", "index.html") },
  ];

  for (const { lang, file } of pricingTargets) {
    assert.ok(fs.existsSync(file), `Missing built pricing page: ${file}`);
    const html = fs.readFileSync(file, "utf8");

    // Extract JSON-LD script blocks
    const matches = [...html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)];
    assert.ok(matches.length >= 1, `No JSON-LD script found in ${lang} pricing page`);

    const parsedBlocks = matches.map((m) => JSON.parse(m[1]));
    const faq = parsedBlocks.find((b) => b["@type"] === "FAQPage");
    assert.ok(faq, `FAQPage JSON-LD missing in ${lang} pricing page`);
    assert.equal(faq["@context"], "https://schema.org");
    assert.ok(Array.isArray(faq.mainEntity) && faq.mainEntity.length === 8, `Expected 8 FAQ items in ${lang}`);

    for (const item of faq.mainEntity) {
      assert.equal(item["@type"], "Question");
      assert.ok(typeof item.name === "string" && item.name.trim().length > 0);
      assert.equal(item.acceptedAnswer?.["@type"], "Answer");
      assert.ok(typeof item.acceptedAnswer?.text === "string" && item.acceptedAnswer.text.trim().length > 0);
    }

    // Verify CTA links use cta_pos rather than hardcoded utm_campaign=nav/pricing-*
    assert.ok(html.includes("cta_pos=nav"), `Missing cta_pos=nav in ${lang} pricing page`);
    assert.ok(html.includes("cta_pos=pricing-free"), `Missing cta_pos=pricing-free in ${lang} pricing page`);
    assert.ok(html.includes("cta_pos=pricing-pro"), `Missing cta_pos=pricing-pro in ${lang} pricing page`);
    assert.ok(html.includes("cta_pos=cta-banner"), `Missing cta_pos=cta-banner in ${lang} pricing page`);
    assert.ok(html.includes("cta_pos=footer"), `Missing cta_pos=footer in ${lang} pricing page`);
    assert.ok(!html.includes("utm_campaign=nav"), `Legacy utm_campaign=nav still present in ${lang} pricing page`);
    assert.ok(!html.includes("utm_campaign=pricing-pro"), `Legacy utm_campaign=pricing-pro still present in ${lang} pricing page`);

    // Verify rel="noopener" preserved on Nav/Footer product links and no empty unconfigured badges/links
    assert.ok(html.includes('rel="noopener"'), `Missing rel="noopener" in ${lang} pricing page`);
    assert.ok(!html.includes('href=""'), `Found empty href="" in ${lang} pricing page`);
    assert.ok(!html.includes("data-trust-badges"), `Unconfigured trust badges should not render in ${lang} pricing page`);
  }
});

test("Built HTML embeds and executes marketing attribution script end-to-end", () => {
  const indexHtml = fs.readFileSync(path.join(DIST, "index.html"), "utf8");
  assert.ok(indexHtml.includes("cta_pos=hero"), "dist/index.html missing cta_pos=hero");

  const inlineModules = [...indexHtml.matchAll(/<script[^>]*type="module"[^>]*>([\s\S]*?)<\/script>/gi)].map(
    (m) => m[1]
  );
  const externalScripts = [...indexHtml.matchAll(/<script[^>]+src="(\/_astro\/[^"]+\.js)"/g)]
    .map((m) => path.join(DIST, m[1].replace(/^\//, "")))
    .filter((p) => fs.existsSync(p))
    .map((p) => fs.readFileSync(p, "utf8"));

  const allScripts = [...inlineModules, ...externalScripts];
  const attributionScript = allScripts.find(
    (code) =>
      code.includes("ldr_mkt_attr") &&
      code.includes("affiliate_code") &&
      code.includes("cta_pos")
  );
  assert.ok(
    attributionScript,
    "Built dist/index.html must include compiled attribution module (inline or bundled)"
  );

  // Execute the compiled production script inside a simulated browser context
  const storage = createMockStorage();
  const ctaNav = createFakeAnchor(
    "https://app.ldr-design.com/?lng=en&utm_source=ldr-website&utm_medium=cta&cta_pos=nav",
    { rel: "noopener" }
  );
  const ctaHero = createFakeAnchor(
    "https://app.ldr-design.com/?lng=en&utm_source=ldr-website&utm_medium=cta&cta_pos=hero"
  );
  const sandbox = {
    URL,
    Date,
    Set,
    JSON,
    Number,
    window: {
      location: {
        href: "https://www.ldr-design.com/?utm_source=test&utm_medium=directory&utm_campaign=launch&affiliate_code=demo",
      },
      localStorage: storage,
    },
    document: {
      referrer: "https://www.bing.com/search?q=ldr",
      querySelectorAll() {
        return [ctaNav, ctaHero];
      },
    },
  };
  vm.runInNewContext(attributionScript, sandbox);

  const rewrittenNav = new URL(ctaNav.getAttribute("href"));
  assert.equal(rewrittenNav.searchParams.get("utm_source"), "test");
  assert.equal(rewrittenNav.searchParams.get("utm_medium"), "directory");
  assert.equal(rewrittenNav.searchParams.get("utm_campaign"), "launch");
  assert.equal(rewrittenNav.searchParams.get("affiliate_code"), "demo");
  assert.equal(rewrittenNav.searchParams.get("cta_pos"), "nav");
  assert.equal(rewrittenNav.searchParams.get("lng"), "en");
  assert.equal(rewrittenNav.searchParams.get("init_ref"), "bing.com");
  assert.equal(ctaNav.getAttribute("rel"), "noopener");

  // Simulate navigating to an internal page without query params
  const ctaPricing = createFakeAnchor(
    "https://app.ldr-design.com/pricing?lng=zh&utm_source=ldr-website&utm_medium=cta&cta_pos=pricing-pro"
  );
  const sandboxPage2 = {
    URL,
    Date,
    Set,
    JSON,
    Number,
    window: {
      location: { href: "https://www.ldr-design.com/zh/pricing/" },
      localStorage: storage,
    },
    document: {
      referrer: "https://www.ldr-design.com/",
      querySelectorAll() {
        return [ctaPricing];
      },
    },
  };
  vm.runInNewContext(attributionScript, sandboxPage2);
  const rewrittenPricing = new URL(ctaPricing.getAttribute("href"));
  assert.equal(rewrittenPricing.searchParams.get("utm_source"), "test");
  assert.equal(rewrittenPricing.searchParams.get("affiliate_code"), "demo");
  assert.equal(rewrittenPricing.searchParams.get("init_ref"), "bing.com");
  assert.equal(rewrittenPricing.searchParams.get("cta_pos"), "pricing-pro");
  assert.equal(rewrittenPricing.searchParams.get("lng"), "zh");

  // Also verify every pricing page & a blog post embeds the attribution script
  for (const relPath of [
    "pricing/index.html",
    "zh/pricing/index.html",
    "use-cases/architectural-lighting/index.html",
    "blog/complete-guide-ai-lighting-design-rendering/index.html",
  ]) {
    const html = fs.readFileSync(path.join(DIST, relPath), "utf8");
    assert.ok(
      html.includes("ldr_mkt_attr") && html.includes("affiliate_code"),
      `Built ${relPath} missing attribution script`
    );
  }
});

console.log(`\nALL ${passed} P0 CHECKS PASSED.`);
