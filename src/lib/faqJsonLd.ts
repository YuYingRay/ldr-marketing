import type { Lang } from "../i18n/ui";
import { htmlLang, useTranslations } from "../i18n/utils";

/** 定价页可见 FAQ 题号，与 src/pages/**\/pricing.astro 渲染保持严格一致。 */
export const PRICING_FAQ_NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8] as const;

/** 第 6 问答案包含指向 /refund 的内链，JSON-LD 纯文本与页面渲染拼接规则一致。 */
export const PRICING_REFUND_FAQ = 6;

/**
 * 基于当前语种定价页实际可见的 8 组 FAQ 文案生成标准 FAQPage JSON-LD。
 * 严格遵循 Google 结构化数据规范：不注入页面不可见的问答。
 */
export function buildPricingFaqJsonLd(lang: Lang) {
  const t = useTranslations(lang);

  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    inLanguage: htmlLang(lang),
    mainEntity: PRICING_FAQ_NUMBERS.map((n) => {
      const answerText =
        n === PRICING_REFUND_FAQ
          ? `${t("faq.a6")}${t("faq.a6.link")}${t("faq.a6.suffix")}`
          : t(`faq.a${n}`);

      return {
        "@type": "Question",
        name: t(`faq.q${n}`),
        acceptedAnswer: {
          "@type": "Answer",
          text: answerText,
        },
      };
    }),
  };
}
