import {z} from "zod";
import {defineTool} from "../../define-tool.js";
import {currentSprint} from "../../sprints.js";
import {
  fieldsByName,
  SPRINT_FIELD,
  START_DATE_FIELD,
  STORY_POINTS_FIELD,
  showValue,
} from "../../ticket-fields.js";
import {withJqlNames} from "../../valid-names.js";

const DEFAULT_COLUMNS = [
  {id: "summary", label: "Summary"},
  {id: "status", label: "Status"},
  {id: "assignee", label: "Assignee", pick: (v) => v ?? "Unassigned"},
  {id: "priority", label: "Priority"},
  {id: "parent", label: "Parent", pick: (v) => v?.key},
  {id: START_DATE_FIELD, label: "Start Date"},
  {id: "duedate", label: "Due Date"},
  {
    id: "timetracking",
    label: "Original Estimate",
    pick: (v) => v?.originalEstimate,
  },
  {id: STORY_POINTS_FIELD, label: "Story Points"},
  {
    id: "timetracking",
    label: "Remaining Estimate",
    pick: (v) => v?.remainingEstimate,
  },
  {id: "timetracking", label: "Time Spent", pick: (v) => v?.timeSpent},
  {id: SPRINT_FIELD, label: "Sprint"},
];

const cell = ({id, pick}, fields) => {
  const value = id === SPRINT_FIELD ? currentSprint(fields[id]) : fields[id];
  return showValue(pick ? pick(value) : value)?.replace(/\s*\n\s*/g, " ");
};

export const registerSearchTickets = (server, jiraRequest) => {
  defineTool(
    server,
    "search_tickets",
    {
      description:
        "Search Jira tickets using JQL query language. Shows status, assignee, priority, parent, dates, estimates, time spent, story points and sprint; pass fields for other columns. For the tickets of a sprint use JQL sprint = <id> (IDs come from list_sprints). Before adding up points or time, set max_results to cover every issue found. Jira may reject ORDER BY parent; sort by key instead.",
      inputSchema: z.object({
        fields: z
          .array(z.string())
          .optional()
          .describe(
            'Show only the key and these fields, by name or ID, e.g. ["Fix Version/s", "customfield_10006"]. To add up time, use timeoriginalestimate, timeestimate and timespent (seconds); the aggregatetime... fields also include subtasks, so adding a parent to its subtasks counts them twice',
          ),
        jql: z
          .string()
          .describe(
            "JQL query, e.g. 'project = PROJ AND status = \"In Progress\"'",
          ),
        max_results: z
          .number()
          .default(25)
          .optional()
          .describe("Max results to return (default 25)"),
      }),
    },
    async ({fields, jql, max_results = 25}, jira) => {
      // The key leads every row already.
      const columns = fields?.length
        ? (await fieldsByName(jira, fields)).filter((c) => c.id !== "issuekey")
        : DEFAULT_COLUMNS;
      const params = new URLSearchParams({
        fields: [...new Set(columns.map((c) => c.id))].join(","),
        jql,
        maxResults: String(max_results),
      });
      const data = await withJqlNames(
        () => jira("GET", `/search?${params}`),
        jira,
      );
      if (!data.issues?.length) return "No issues found";

      const rows = data.issues.map(({fields: f = {}, key}) => ({
        cells: new Map(columns.map((c) => [c, cell(c, f)])),
        key,
      }));
      // The caller pays tokens per cell: drop columns empty on every row, state identical ones once.
      const collapsible = columns.filter((c) => c.id !== "summary");
      const values = (c) => rows.map((r) => r.cells.get(c)).filter(Boolean);
      // "All: X" must hold for every row, so a column filled on only some rows never counts as constant.
      const constant =
        rows.length >= 3
          ? collapsible.filter(
              (c) =>
                values(c).length === rows.length &&
                new Set(values(c)).size === 1,
            )
          : [];
      const empty = collapsible.filter((c) => !values(c).length);
      const shown = columns.filter(
        (c) => values(c).length && !constant.includes(c),
      );

      const line = (cells) => cells.join(" | ");
      // Name dropped columns, or "no due dates" reads as "can't see due dates" and costs a get_ticket per row.
      const notes = [
        constant.length &&
          `All: ${constant.map((c) => `${c.label}=${rows[0].cells.get(c)}`).join(", ")}`,
        empty.length &&
          `Unset for every row: ${empty.map((c) => c.label).join(", ")}`,
      ].filter(Boolean);
      return [
        `Found ${data.total} issue(s) (showing ${rows.length})` +
          `${notes.length ? `. ${notes.join(". ")}` : ""}\n`,
        line(["KEY", ...shown.map((c) => c.label)]),
        ...rows.map((r) =>
          line([r.key, ...shown.map((c) => r.cells.get(c) ?? "-")]),
        ),
      ].join("\n");
    },
    jiraRequest,
  );
};
