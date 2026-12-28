import type { Lang } from "../i18n/ui";
import { assertCoversAllLangs } from "../i18n/validate";

export type SocialPlatform = "youtube" | "pinterest" | "linkedin" | "x";
export type TrustBadgePlatform = "product-hunt" | "g2" | "trustpilot";
export type BadgePlacement = "footer" | "pricing";

export interface SocialLinkConfig {
  id: SocialPlatform;
  label: string;
  /** 留空时不渲染，避免页脚出现空链或占位假链。 */
  url: string;
}

export interface TrustBadgeConfig {
  id: TrustBadgePlatform;
  label: string;
  /** 第三方评价/发布页外链；留空时不渲染。 */
  url: string;
  /** 可选官方徽章图片 URL（如 Product Hunt SVG embed 图）；留空则渲染简洁文字胶囊链接。 */
  badgeImageUrl?: string;
  badgeAlt?: string;
  badgeWidth?: number;
  badgeHeight?: number;
  /** 可选官方完整徽章 HTML 片段（仅在需要原生 widget 嵌入时填写）。 */
  embedHtml?: string;
  placements: readonly BadgePlacement[];
}

export interface AffiliateProgramConfig {
  /**
   * 开关：默认 false。
   * 开通 Creem Affiliate Portal 后，填入 `portalUrl` 并将 `enabled` 改为 `true`，
   * 页脚即自动按 7 语种展示推广合作入口；未开通前不暴露未完成空壳页或死链给爬虫。
   */
  enabled: boolean;
  /** Creem Affiliate Portal 注册/登录链接（外链，自动附带 rel="noopener noreferrer"）。 */
  portalUrl: string;
  /** 可选站内落地页路径（如未来新增 /affiliates 路由时填写，如 "/affiliates"）。 */
  landingPath: string;
  labels: Record<Lang, string>;
}

/**
 * 官方社媒外链配置（YouTube / Pinterest / LinkedIn / X）。
 * 填入真实 URL 后自动在页脚渲染，并强制携带 rel="noopener noreferrer"。
 */
export const socialLinks: readonly SocialLinkConfig[] = [
  { id: "youtube", label: "YouTube", url: "" },
  { id: "pinterest", label: "Pinterest", url: "" },
  { id: "linkedin", label: "LinkedIn", url: "" },
  { id: "x", label: "X", url: "" },
];

/**
 * 第三方评价与信任徽章位配置（Product Hunt / G2 / Trustpilot）。
 * 默认留空不渲染任何占位；填入真实链接或徽章图后自动在页脚与定价页展示。
 */
export const trustBadges: readonly TrustBadgeConfig[] = [
  {
    id: "product-hunt",
    label: "Product Hunt",
    url: "",
    badgeImageUrl: "",
    badgeAlt: "LDR on Product Hunt",
    placements: ["footer", "pricing"],
  },
  {
    id: "g2",
    label: "G2",
    url: "",
    badgeImageUrl: "",
    badgeAlt: "LDR reviews on G2",
    placements: ["footer", "pricing"],
  },
  {
    id: "trustpilot",
    label: "Trustpilot",
    url: "",
    badgeImageUrl: "",
    badgeAlt: "LDR reviews on Trustpilot",
    placements: ["footer", "pricing"],
  },
];

/**
 * Affiliate / 推广合作入口配置。
 */
export const affiliateProgram: AffiliateProgramConfig = {
  enabled: false,
  portalUrl: "",
  landingPath: "",
  labels: {
    en: "Affiliates",
    zh: "推广合作",
    ja: "アフィリエイト",
    ko: "제휴 프로그램",
    de: "Partnerprogramm",
    ar: "التسويق بالعمولة",
    tr: "İş Ortaklığı",
  },
};

assertCoversAllLangs("affiliateProgram.labels", affiliateProgram.labels);

export function getActiveSocialLinks(): SocialLinkConfig[] {
  return socialLinks.filter((item) => item.url.trim().length > 0);
}

export function getActiveTrustBadges(placement: BadgePlacement): TrustBadgeConfig[] {
  return trustBadges.filter(
    (badge) =>
      badge.placements.includes(placement) &&
      (badge.url.trim().length > 0 || Boolean(badge.embedHtml?.trim()))
  );
}

export function getAffiliateFooterLink(
  lang: Lang
): { label: string; href: string; external: boolean } | null {
  if (!affiliateProgram.enabled) return null;
  const portalUrl = affiliateProgram.portalUrl.trim();
  if (portalUrl) {
    return {
      label: affiliateProgram.labels[lang],
      href: portalUrl,
      external: true,
    };
  }
  const landingPath = affiliateProgram.landingPath.trim();
  if (landingPath) {
    return {
      label: affiliateProgram.labels[lang],
      href: landingPath,
      external: false,
    };
  }
  return null;
}
