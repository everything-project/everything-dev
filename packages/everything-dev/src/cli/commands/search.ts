import type { CommandContext, ResultRenderer } from "./context";

export const searchRenderers: Record<string, ResultRenderer> = {
  search: async (result: any, _ctx: CommandContext) => {
    if (result?.status === "error") return;
    const rows: Array<Record<string, unknown>> = result?.results ?? [];
    if (rows.length === 0) {
      console.log(result?.query ? `no apps match "${result.query}"` : "no published apps found");
      return;
    }
    for (const row of rows) {
      const fields = [
        `key=${row.key}`,
        `ref=${row.ref}`,
        row.title ? `title=${JSON.stringify(row.title)}` : null,
        row.digest ? `digest=${row.digest}` : null,
        row.description ? `description=${JSON.stringify(row.description)}` : null,
        row.category ? `category=${row.category}` : null,
        Array.isArray(row.tags) && row.tags.length > 0 ? `tags=${row.tags.join(",")}` : null,
      ].filter(Boolean);
      console.log(fields.join(" "));
    }
    if (result?.nextCursor !== undefined && result?.nextCursor !== null) {
      console.log(`nextCursor=${result.nextCursor}`);
    }
  },
};
