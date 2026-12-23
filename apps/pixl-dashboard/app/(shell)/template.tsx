// Remounts whenever the top-level section changes (/shop -> /orders), so each
// section plays its entrance once. Search-param changes and moves within a
// section keep the same instance (see app/motion.css).
export default function Template({ children }: { children: React.ReactNode }) {
  return <div className="mo-page">{children}</div>;
}
