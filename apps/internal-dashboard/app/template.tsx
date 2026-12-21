// Remounts whenever the top-level section changes (/review -> /players), so
// each section's content plays its entrance once. Search-param changes and
// moves within a section keep the same instance (see motion.css).
export default function Template({ children }: { children: React.ReactNode }) {
  return <div className="hc-page">{children}</div>;
}
