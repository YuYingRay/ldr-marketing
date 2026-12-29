/**
 * 营销站跨子域 UTM、初始 Referrer 与 Affiliate 参数持久化及透传。
 *
 * 设计与隐私边界（对齐产品站 `attribution.ts` RULE-024 及隐私政策 8(c)/8(d)）：
 * - 零第三方依赖，不写 cookie，不采集 IP/UA/完整来源 URL。
 * - `init_ref` 仅记录外部 referrer 的干净主机名（去掉路径/查询串/www.），排除 `ldr-design.com` 及其子域与自身 host。
 * - 所有 UTM / affiliate 值均先拦截疑似邮箱（含 `@` / `%40`），再按白名单字符集清洗与限长。
 * - 持久化在 `localStorage`（key: `ldr_mkt_attr`），TTL = 60 天，全程 `try/catch` 兼容隐私模式；
 *   若访客无任何外部归因参数且无外部 referrer，不写入 `localStorage`。
 *
 * 更新策略：
 * - `init_ref`：First-Touch（首次外部 referrer 记录后 60 天内不被覆盖）。
 * - `utm_*`：Last-Non-Direct Touch（站内无参跳转保留既有外部 UTM；新落地携带非 `ldr-website` 的外部 UTM 时整组替换并续期 60 天）。
 * - `affiliate_code`（归一化自 `affiliate_code` / `ref` / `via`）：Last-Click Affiliate Touch（新带入推广码时更新并续期 60 天；无参跳转保留既有推广码）。
 */

export const STORAGE_KEY = "ldr_mkt_attr";
export const TTL_MS = 60 * 24 * 60 * 60 * 1000; // 60 days

export const UTM_KEYS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
] as const;

export type UtmKey = (typeof UTM_KEYS)[number];

const AFFILIATE_PARAM_KEYS = ["affiliate_code", "ref", "via"] as const;

const TARGET_APP_HOSTS = new Set(["app.ldr-design.com", "ldr-app.vercel.app"]);

const FALLBACK_UTM_SOURCE = "ldr-website";
const FALLBACK_UTM_MEDIUM = "cta";

const EMAIL_LIKE = /@|%(?:25)*40/i;
const RAW_MAX_LEN = 200;
const UTM_MAX_LEN = 40;
const AFFILIATE_MAX_LEN = 64;
const CTA_POS_MAX_LEN = 40;
const HOST_MAX_LEN = 100;

export interface StoredAttribution {
  v: 1;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  utm_term?: string;
  affiliate_code?: string;
  init_ref?: string;
  capturedAt: number;
  expiresAt: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** 清洗 UTM / cta_pos 值：拦截疑似邮箱，小写化为 [a-z0-9_-]，≤40 字符。 */
export function cleanUtmValue(raw: unknown, maxLen = UTM_MAX_LEN): string | undefined {
  if (typeof raw !== "string") return undefined;
  if (EMAIL_LIKE.test(raw)) return undefined;
  const cleaned = raw
    .slice(0, RAW_MAX_LEN)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, maxLen)
    .replace(/_+$/g, "");
  return cleaned || undefined;
}

/** 清洗推广码（保留大小写以兼容大小写敏感的 Creem/渠道码），仅允许 [A-Za-z0-9_-]。 */
export function cleanAffiliateCode(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  if (EMAIL_LIKE.test(raw)) return undefined;
  const cleaned = raw
    .slice(0, RAW_MAX_LEN)
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "")
    .slice(0, AFFILIATE_MAX_LEN);
  return cleaned || undefined;
}

function isOwnDomain(host: string, selfHost?: string): boolean {
  if (host === "ldr-design.com" || host.endsWith(".ldr-design.com")) return true;
  if (host === "ldr-app.vercel.app") return true;
  if (selfHost) {
    const normalizedSelf = selfHost.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
    if (host === normalizedSelf) return true;
  }
  return false;
}

/**
 * 提取干净的外部 referrer 主机名（不保留完整 URL / 路径 / 查询串）。
 * 自身域名（ldr-design.com 及其子域）返回 undefined。
 */
export function cleanExternalReferrer(
  referrer: unknown,
  selfHost?: string
): string | undefined {
  if (typeof referrer !== "string" || referrer.trim() === "") return undefined;
  let url: URL;
  try {
    url = new URL(referrer.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  const host = url.hostname
    .toLowerCase()
    .replace(/^www\./, "")
    .replace(/\.$/, "");
  if (!host || host.length > HOST_MAX_LEN || !/^[a-z0-9.-]+$/.test(host)) {
    return undefined;
  }
  if (isOwnDomain(host, selfHost)) return undefined;
  return host;
}

function hasAnyUtm(record: Partial<StoredAttribution>): boolean {
  return UTM_KEYS.some((k) => Boolean(record[k]));
}

function hasAnyAttributionData(record: Partial<StoredAttribution>): boolean {
  return hasAnyUtm(record) || Boolean(record.affiliate_code) || Boolean(record.init_ref);
}

/** 读取并校验持久化归因数据；过期或损坏时返回 null。 */
export function readStoredAttribution(
  storage: StorageLike | null | undefined,
  now: number = Date.now()
): StoredAttribution | null {
  if (!storage) return null;
  let raw: string | null = null;
  try {
    raw = storage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const o = parsed as Record<string, unknown>;
  if (typeof o.expiresAt !== "number" || !Number.isFinite(o.expiresAt) || now > o.expiresAt) {
    try {
      storage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    return null;
  }

  const out: StoredAttribution = {
    v: 1,
    capturedAt: typeof o.capturedAt === "number" && Number.isFinite(o.capturedAt) ? o.capturedAt : now,
    expiresAt: o.expiresAt,
  };

  for (const key of UTM_KEYS) {
    const val = cleanUtmValue(o[key]);
    if (val) out[key] = val;
  }
  // 防御：确保存储中不会误把回退来源当作外部 UTM
  if (out.utm_source === FALLBACK_UTM_SOURCE) {
    for (const key of UTM_KEYS) delete out[key];
  }

  const aff = cleanAffiliateCode(o.affiliate_code);
  if (aff) out.affiliate_code = aff;

  if (typeof o.init_ref === "string") {
    const refHost = o.init_ref.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
    if (refHost && refHost.length <= HOST_MAX_LEN && /^[a-z0-9.-]+$/.test(refHost) && !isOwnDomain(refHost)) {
      out.init_ref = refHost;
    }
  }

  return hasAnyAttributionData(out) ? out : null;
}

/**
 * 捕获当前页面的外部 UTM、推广码及首次外部 Referrer，并与已有记录合并持久化。
 * 隐私模式下 `localStorage` 不可用时仍返回内存态归因结果，保证当前页 CTA 透传生效。
 */
export function captureAttribution(input: {
  href: string;
  referrer: string;
  storage?: StorageLike | null;
  now?: number;
}): StoredAttribution | null {
  const now = input.now ?? Date.now();
  const existing = readStoredAttribution(input.storage, now);

  let params: URLSearchParams | null = null;
  let selfHost: string | undefined;
  try {
    const currentUrl = new URL(input.href);
    params = currentUrl.searchParams;
    selfHost = currentUrl.hostname;
  } catch {
    params = null;
  }

  // 1. 提取当前 URL 的外部 UTM（忽略 utm_source=ldr-website）
  const incomingUtm: Partial<Record<UtmKey, string>> = {};
  let hasIncomingExternalUtm = false;
  if (params) {
    const rawSource = cleanUtmValue(params.get("utm_source"));
    if (rawSource !== FALLBACK_UTM_SOURCE) {
      for (const key of UTM_KEYS) {
        const val = cleanUtmValue(params.get(key));
        if (val) {
          incomingUtm[key] = val;
          hasIncomingExternalUtm = true;
        }
      }
    }
  }

  // 2. 提取当前 URL 的推广码（优先级：affiliate_code > ref > via）
  let incomingAffiliate: string | undefined;
  if (params) {
    for (const key of AFFILIATE_PARAM_KEYS) {
      const val = cleanAffiliateCode(params.get(key));
      if (val) {
        incomingAffiliate = val;
        break;
      }
    }
  }

  // 3. 提取外部 Referrer（仅首次保留）
  const incomingRef = cleanExternalReferrer(input.referrer, selfHost);

  const merged: StoredAttribution = {
    v: 1,
    capturedAt: existing?.capturedAt ?? now,
    expiresAt: existing?.expiresAt ?? now + TTL_MS,
  };

  // UTM: Last-Non-Direct Touch（有新外部 UTM 时整组替换，避免不同活动参数混拼）
  if (hasIncomingExternalUtm) {
    for (const key of UTM_KEYS) {
      if (incomingUtm[key]) merged[key] = incomingUtm[key];
    }
    merged.expiresAt = now + TTL_MS;
  } else if (existing) {
    for (const key of UTM_KEYS) {
      if (existing[key]) merged[key] = existing[key];
    }
  }

  // Affiliate: Last-Click Affiliate Touch
  if (incomingAffiliate) {
    merged.affiliate_code = incomingAffiliate;
    merged.expiresAt = now + TTL_MS;
  } else if (existing?.affiliate_code) {
    merged.affiliate_code = existing.affiliate_code;
  }

  // Initial referrer: First-Touch（已有则保留首次）
  if (existing?.init_ref) {
    merged.init_ref = existing.init_ref;
  } else if (incomingRef) {
    merged.init_ref = incomingRef;
    merged.expiresAt = now + TTL_MS;
  }

  if (!hasAnyAttributionData(merged)) {
    return null;
  }

  const changed =
    !existing ||
    hasIncomingExternalUtm ||
    Boolean(incomingAffiliate) ||
    (!existing.init_ref && Boolean(incomingRef));

  if (changed && input.storage) {
    try {
      input.storage.setItem(STORAGE_KEY, JSON.stringify(merged));
    } catch {
      // 隐私模式 / 存储配额受限：仅依赖当前页内存态透传
    }
  }

  return merged;
}

export function isTargetAppUrl(rawHref: string, baseHref?: string): boolean {
  try {
    const url = baseHref ? new URL(rawHref, baseHref) : new URL(rawHref);
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      TARGET_APP_HOSTS.has(url.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

/**
 * 按归因状态改写指向产品站（`app.ldr-design.com` / `ldr-app.vercel.app`）的链接。
 * 非产品站链接原样返回。
 */
export function rewriteAppUrl(
  rawHref: string,
  attribution: StoredAttribution | null,
  options?: { baseHref?: string; fallbackCtaPos?: string }
): string {
  let url: URL;
  try {
    url = options?.baseHref ? new URL(rawHref, options.baseHref) : new URL(rawHref);
  } catch {
    return rawHref;
  }

  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    !TARGET_APP_HOSTS.has(url.hostname.toLowerCase())
  ) {
    return rawHref;
  }

  const params = url.searchParams;
  const linkSource = cleanUtmValue(params.get("utm_source"));
  const isFallbackLink = linkSource === FALLBACK_UTM_SOURCE;

  // 提取按钮位置：cta_pos > 旧硬编码 utm_campaign（仅当 utm_source=ldr-website）> data-cta-pos
  const ctaPos =
    cleanUtmValue(params.get("cta_pos"), CTA_POS_MAX_LEN) ||
    (isFallbackLink ? cleanUtmValue(params.get("utm_campaign"), CTA_POS_MAX_LEN) : undefined) ||
    cleanUtmValue(options?.fallbackCtaPos, CTA_POS_MAX_LEN);

  // 清除旧的回退 UTM 字段，准备按归因优先级重写
  if (isFallbackLink) {
    for (const key of UTM_KEYS) params.delete(key);
  }

  const externalUtmAvailable = Boolean(attribution && hasAnyUtm(attribution));

  if (externalUtmAvailable && attribution) {
    // 优先透传外部原始 UTM，绝不用 ldr-website 覆盖
    for (const key of UTM_KEYS) {
      params.delete(key);
      if (attribution[key]) {
        params.set(key, attribution[key]!);
      }
    }
  } else {
    // 无外部 UTM 时回退为站内默认来源
    const existingNonFallbackSource =
      linkSource && linkSource !== FALLBACK_UTM_SOURCE ? linkSource : undefined;
    if (!existingNonFallbackSource) {
      params.set("utm_source", FALLBACK_UTM_SOURCE);
      params.set("utm_medium", FALLBACK_UTM_MEDIUM);
    }
  }

  if (ctaPos) {
    params.set("cta_pos", ctaPos);
  }

  if (attribution?.affiliate_code) {
    params.set("affiliate_code", attribution.affiliate_code);
  }

  if (attribution?.init_ref) {
    params.set("init_ref", attribution.init_ref);
  }

  return url.href;
}

/** 扫描并改写页面中所有指向产品站的 `<a>` 链接（完整保留 `lng`、`rel` 等属性）。 */
export function rewriteAllAppLinks(
  root: ParentNode,
  attribution: StoredAttribution | null,
  baseHref?: string
): number {
  const anchors = root.querySelectorAll<HTMLAnchorElement>("a[href]");
  let updated = 0;
  for (const anchor of anchors) {
    const rawHref = anchor.getAttribute("href");
    if (!rawHref || !isTargetAppUrl(rawHref, baseHref)) continue;
    const nextHref = rewriteAppUrl(rawHref, attribution, {
      baseHref,
      fallbackCtaPos: anchor.getAttribute("data-cta-pos") ?? undefined,
    });
    if (nextHref !== rawHref) {
      anchor.setAttribute("href", nextHref);
      updated++;
    }
  }
  return updated;
}

/** 浏览器入口：捕获归因 + 改写全页产品站 CTA 链接。 */
export function initMarketingAttribution(): StoredAttribution | null {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return null;
  }
  let storage: StorageLike | null = null;
  try {
    storage = window.localStorage;
  } catch {
    storage = null;
  }

  const attribution = captureAttribution({
    href: window.location.href,
    referrer: document.referrer || "",
    storage,
  });

  rewriteAllAppLinks(document, attribution, window.location.href);
  return attribution;
}
