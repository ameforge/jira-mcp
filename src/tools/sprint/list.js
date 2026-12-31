import {z} from "zod";
import {defineTool} from "../../define-tool.js";
import {openSprints} from "../../sprints.js";

export const registerListSprints = (server, jiraRequest) => {
  defineTool(
    server,
    "list_sprints",
    {
      description:
        "List the sprints of a project's scrum boards (active and future ones unless state says otherwise), with the IDs move_to_sprint and JQL sprint = <id> take",
      inputSchema: z.object({
        project: z.string().describe("Project key, e.g. PROJ"),
        state: z
          .array(z.enum(["active", "future", "closed"]))
          .optional()
          .describe(
            'Sprint states to list (default active and future); ["closed"] for past sprints',
          ),
      }),
    },
    async ({project, state}, jira) => {
      const states = state?.length ? state : ["active", "future"];
      const key = project.trim().toUpperCase();
      const sprints = await openSprints(jira, key, states.join());
      if (!sprints.length) return `No ${states.join(" or ")} sprints in ${key}`;
      const day = (d) => d?.slice(0, 10);
      return sprints
        .map(
          (s) =>
            `${s.id} | ${s.name} | ${s.state}` +
            (s.startDate ? ` | ${day(s.startDate)} to ${day(s.endDate)}` : "") +
            (s.goal ? ` | goal: ${s.goal}` : ""),
        )
        .join("\n");
    },
    jiraRequest,
  );
};
