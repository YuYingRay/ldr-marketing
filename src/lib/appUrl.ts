import type { Lang } from "../i18n/ui";

/**
 * 指向产品站的所有入口链接都从这里生成。
 *
 * 收敛之前这个域名在 5 个组件里各写了一遍（Nav / Hero / CTABanner /
 * PricingTable / Footer），换域名要改 5 处，而且没有任何东西会提醒你漏了哪处。
 */
const APP_ORIGIN = "https://app.ldr-design.com";

/**
 * 静态构建期写入的默认回退归因参数（无外部 UTM 且无 JS 时的兜底）。
 *
 * 2026-12 跨子域 UTM / Affiliate 透传改造：
 * - 按钮位置改为独立参数 `cta_pos`（不再占用 `utm_campaign`），
 *   避免覆盖外部投放/目录/KOL 带入的 `utm_campaign`。
 * - 运行时由全站客户端脚本（`src/lib/attribution.ts`，挂载在 `BaseLayout.astro`）
 *   读取 60 天持久化的外部 UTM / `affiliate_code` / `init_ref` 并改写所有指向
 *   `app.ldr-design.com` / `ldr-app.vercel.app` 的 `<a>` 链接：
 *   有外部 UTM 时优先透传外部原始 UTM；无外部 UTM 时保留 `utm_source=ldr-website&utm_medium=cta`。
 * - 语区继续通过 `?lng=` 传递给产品站（i18n + 首触归因 `ft_lng`）。
 */
const UTM_ENABLED = true;

/**
 * 链接在页面上的位置，统一通过独立参数 `cta_pos` 传递。
 * 写成类型而不是注释里的约定，是为了在编辑器里能补全、改名时能被找到。
 */
export type CtaPlacement =
  | "nav"
  | "hero"
  | "cta-banner"
  | "footer"
  | `pricing-${string}`;

/**
 * 生成指向产品站的链接。
 *
 * @param path      产品站上的路径，如 "/" 或 "/pricing"
 * @param lang      当前页面语言，作为 ?lng= 交给产品站（i18n + 首触归因的 ft_lng）
 * @param placement 链接位置，作为 ?cta_pos= 传递
 */
export function appLink(
  path: string,
  lang: Lang,
  placement: CtaPlacement
): string {
  const url = new URL(path, APP_ORIGIN);

  // 语言交接（2026-08-26 多语言第一期）：两个域的 localStorage 互不相通，产品站靠 ?lng=
  // 接住用户在营销站选的语言（产品站 i18n 检测顺序 querystring → localStorage → navigator，
  // 命中即写入 localStorage，之后不再依赖 URL）。产品站尚未开放的语言会回落英文，无副作用。
  url.searchParams.set("lng", lang);

  if (UTM_ENABLED) {
    url.searchParams.set("utm_source", "ldr-website");
    url.searchParams.set("utm_medium", "cta");
    url.searchParams.set("cta_pos", placement);
  }

  return url.href;
}
