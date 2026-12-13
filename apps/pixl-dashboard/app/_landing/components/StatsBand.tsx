"use client";

import { motion } from "framer-motion";
import { useEnded, type Results } from "./EndedProvider";
import { useLocale } from "./LocaleProvider";

type StatKey = keyof Results;

// Locale-aware number and dollar formatting for the five totals.
function useFormat() {
  const { lang } = useLocale();
  const num = new Intl.NumberFormat(lang);
  const usd = new Intl.NumberFormat(lang, { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  return (key: StatKey, results: Results) => (key === "rewardsUsd" ? usd.format(results[key]) : num.format(results[key]));
}

/**
 * One raw total: the number in the shop's number style with its localized
 * label beside it, no box. Drop it anywhere on the landing page. Renders
 * nothing until the program has ended and the numbers have loaded, so before
 * the deadline the page is exactly what it always was.
 */
export function Stat({
  k,
  className,
  numberClassName = "text-2xl sm:text-3xl text-[#ec3750]",
  labelClassName = "text-xs sm:text-sm text-black/60",
}: {
  k: StatKey;
  className?: string;
  numberClassName?: string;
  labelClassName?: string;
}) {
  const { ended, results } = useEnded();
  const { dict } = useLocale();
  const format = useFormat();
  if (!ended || !results) return null;
  return (
    <span className={`inline-flex items-baseline gap-2 ${className ?? ""}`}>
      <span className={`font-sans font-bold leading-none tabular-nums ${numberClassName}`}>{format(k, results)}</span>
      <span className={`font-sans font-bold uppercase tracking-wide ${labelClassName}`}>{dict.ended.labels[k]}</span>
    </span>
  );
}

/**
 * A one-line callout for a specific section. `line` is a dictionary key under
 * `ended` whose text holds {users} {projectsCreated} {projectsShipped}
 * {hoursShipped} {rewardsUsd} placeholders. Renders nothing before the end.
 */
export function EndedLine({ line }: { line: "shopLine" | "questLine" }) {
  const { ended, results } = useEnded();
  const { dict } = useLocale();
  const format = useFormat();
  if (!ended || !results) return null;
  const text = (dict.ended[line] as string).replace(/\{(\w+)\}/g, (m, k: string) =>
    k in results ? format(k as StatKey, results) : m,
  );
  return (
    <motion.p
      className="mt-4 font-sans text-lg font-bold tabular-nums text-[#ec3750] md:text-2xl"
      initial={{ opacity: 0, y: 12 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true }}
      transition={{ duration: 0.5 }}
    >
      {text}
    </motion.p>
  );
}
