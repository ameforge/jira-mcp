import {z} from "zod";
import {defineTool} from "../../define-tool.js";
import {JIRA_HOST} from "../../jira-client.js";
import {READ_BACK_NOTE, textCheck} from "../../ticket-fields.js";

export const registerAddComment = (server, jiraRequest) => {
  defineTool(
    server,
    "add_comment",
    {
      description: `Add a comment to a Jira ticket. ${READ_BACK_NOTE}`,
      inputSchema: z.object({
        body: z.string().describe("Comment text (plain text)"),
        ticket_id: z.string().describe("Jira issue key, e.g. PROJ-234"),
      }),
    },
    async ({ticket_id, body}, jira) => {
      const result = await jira("POST", `/issue/${ticket_id}/comment`, {body});
      const commentUrl = `${JIRA_HOST}/browse/${ticket_id}?focusedCommentId=${result.id}`;
      return `Comment added: ${commentUrl} (${textCheck(body, result.body)})`;
    },
    jiraRequest,
  );
};
