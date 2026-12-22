import Link from "next/link";

export interface FilterGroupProps {
  title: string;
  hint: string;
  chips: { label: string; href: string; on: boolean }[];
}

// Every chip is a plain link, so a filter selection is shareable and survives a
// reload. scroll={false} keeps the open panel where it is while picking several.
export function FilterChips({ groups }: { groups: FilterGroupProps[] }) {
  return groups.map((g) => (
    <div key={g.title} className="fw-filter-group">
      <div className="fw-filter-group-title">
        <strong>{g.title}</strong>
        <span>{g.hint}</span>
      </div>
      <nav className="fw-chips" aria-label={g.title}>
        {g.chips.map((c) => (
          <Link key={c.label + c.href} href={c.href} scroll={false} prefetch={false} className="fw-chip" aria-current={c.on ? "true" : undefined}>
            {c.label}
          </Link>
        ))}
      </nav>
    </div>
  ));
}
