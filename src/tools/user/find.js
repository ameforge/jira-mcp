import {z} from "zod";
import {defineTool} from "../../define-tool.js";

const userLine = (u) =>
  `${u.name} | ${u.displayName}${u.emailAddress ? ` | ${u.emailAddress}` : ""}${u.active === false ? " (inactive)" : ""}`;

export const registerFindUser = (server, jiraRequest) => {
  defineTool(
    server,
    "find_user",
    {
      description:
        "Find Jira users by part of a username, display name or email, or the current user when query is left out. Returns the username that assignee and watcher fields take",
      inputSchema: z.object({
        max_results: z.number().int().min(1).max(50).default(10).optional(),
        query: z
          .string()
          .optional()
          .describe(
            'Part of a name, e.g. "nam" or "Chu Phuong"; leave out for the current user',
          ),
      }),
    },
    async ({query, max_results = 10}, jira) => {
      if (query === undefined) return userLine(await jira("GET", "/myself"));
      const q = query.trim();
      if (!q) throw new Error("query is empty");
      const params = new URLSearchParams({
        maxResults: String(max_results),
        username: q,
      });
      const users = await jira("GET", `/user/search?${params}`);
      if (!users?.length) return `No users match "${q}"`;
      return users.map(userLine).join("\n");
    },
    jiraRequest,
  );
};
