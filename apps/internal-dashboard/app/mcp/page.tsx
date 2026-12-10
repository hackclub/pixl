import { requirePage } from "@/lib/guard";
import { listActiveTokens, listTokensFor } from "@/lib/mcp/tokenStore";
import { toolsFor } from "@/lib/mcp/tools";
import { MAX_ACTIVE_TOKENS, MAX_TTL_DAYS, tokenState } from "@/lib/mcp/tokens";
import { Badge, Card, CardHeader, Muted, PageHeader } from "@/app/_ui/ui";
import { McpTokens, type TokenView } from "./McpTokens";

export const metadata = { title: "MCP" };
export const dynamic = "force-dynamic";

export default async function McpPage() {
  const access = await requirePage("staff");
  const slackId = access.session.slackId;
  const now = Date.now();

  const [mine, everyone] = await Promise.all([
    listTokensFor(slackId),
    access.isOwner ? listActiveTokens() : Promise.resolve([]),
  ]);
  const toView = (t: (typeof mine)[number]): TokenView => ({
    id: t.id,
    label: t.label,
    prefix: t.prefix,
    createdAt: t.created_at,
    expiresAt: t.expires_at,
    lastUsedAt: t.last_used_at,
    state: tokenState(t, now),
    owner: t.slack_id,
  });
  const tools = toolsFor(access);

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <PageHeader
        title="MCP access"
        description="Let Claude Code, Claude Desktop or any MCP client read Pixl for you. It can do exactly what your role can, read-only, and never sees player personal details."
      />

      <McpTokens
        mine={mine.map(toView)}
        everyone={access.isOwner ? everyone.filter((t) => t.slack_id !== slackId).map(toView) : []}
        endpoint={`${process.env.BASE_URL ?? ""}/api/mcp`}
        activeLimit={MAX_ACTIVE_TOKENS}
        maxDays={MAX_TTL_DAYS}
        isOwner={access.isOwner}
      />

      <Card>
        <CardHeader title="Tools your role unlocks" count={tools.length} />
        <ul className="flex flex-col gap-2">
          {tools.map((t) => (
            <li key={t.name} className="flex flex-wrap items-baseline gap-2">
              <code className="hc-mono">{t.name}</code>
              <Badge outline>{typeof t.requirement === "string" ? t.requirement : "review"}</Badge>
              <Muted>{t.title}</Muted>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
