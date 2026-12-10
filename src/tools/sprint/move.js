import {z} from "zod";
import {defineTool} from "../../define-tool.js";
import {AGILE, sprintId} from "../../sprints.js";

export const registerMoveToSprint = (server, jiraRequest) => {
  defineTool(
    server,
    "move_to_sprint",
    {
      description:
        "Move Jira tickets into an active or future sprint, by sprint name or ID",
      inputSchema: z.object({
        sprint: z
          .string()
          .describe('Sprint name (e.g. "PROJ Sprint 12") or numeric sprint ID'),
        ticket_ids: z
          .array(z.string())
          .min(1)
          .describe('Issue keys to move, e.g. ["PROJ-1", "PROJ-2"]'),
      }),
    },
    async ({ticket_ids, sprint}, jira) => {
      const issues = ticket_ids.map((k) => k.trim().toUpperCase());
      const {id, name} = await sprintId(jira, issues[0].split("-")[0], sprint);
      await jira("POST", `${AGILE}/sprint/${id}/issue`, {issues});
      return `Moved ${issues.join(", ")} to sprint ${name}`;
    },
    jiraRequest,
  );
};
