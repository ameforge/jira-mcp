import {z} from "zod";
import {runBatch} from "../../batch.js";
import {defineTool} from "../../define-tool.js";
import {jiraDownload} from "../../jira-client.js";
import {
  fieldsByName,
  SPRINT_FIELD,
  START_DATE_FIELD,
  STORY_POINTS_FIELD,
  showValue,
} from "../../ticket-fields.js";
import {worklogTypes} from "../worklog/worklog-pro.js";

// Only formats MCP clients can render as images; SVG and the rest stay name-only.
const IMAGE_TYPES = new Set([
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
]);
const IMAGE_LIMIT = 5;
// Past 20 images in one request, Claude applies a stricter per-image limit.
export const IMAGE_LIMIT_MAX = 20;
// Claude caps base64 at 5 MB per image on Bedrock and Google Cloud; images resend on every later turn.
const IMAGE_MAX_B64 = 5_000_000;
const IMAGES_TOTAL_B64 = 10_000_000;
const b64Size = (bytes) => Math.ceil(bytes / 3) * 4;

const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;

export const fetchImages = async (attachments, download, limit) => {
  const images = attachments.filter((a) => IMAGE_TYPES.has(a.mimeType));
  const picked = [];
  // Named so the caller knows which screenshot it missed and that raising image_limit won't bring it back.
  const skipped = [];
  let overLimit = 0;
  let budget = IMAGES_TOTAL_B64;
  for (const a of images) {
    const size = b64Size(a.size);
    if (picked.length === limit) overLimit++;
    else if (size > IMAGE_MAX_B64)
      skipped.push(`  ${a.filename}: not shown, too large (${mb(a.size)})`);
    else if (size > budget)
      skipped.push(`  ${a.filename}: not shown, total size cap reached`);
    else {
      picked.push(a);
      budget -= size;
    }
  }
  const results = await Promise.allSettled(
    picked.map((a) => download(a.content)),
  );
  const blocks = [];
  const notes = [];
  results.forEach((r, i) => {
    const a = picked[i];
    if (r.status === "fulfilled") {
      notes.push(`  [image ${blocks.length + 1}] ${a.filename}`);
      blocks.push({data: r.value, mimeType: a.mimeType, type: "image"});
    } else notes.push(`  ${a.filename}: download failed (${r.reason.message})`);
  });
  notes.push(...skipped);
  if (overLimit)
    notes.push(`  ${overLimit} more image(s) not shown (max ${limit} images)`);
  return {blocks, notes};
};

// A busy ticket carries hundreds of comments; the newest are the ones that answer questions.
const COMMENT_LIMIT = 20;

const formatComments = ({comments = [], total = 0} = {}) => {
  if (!comments.length) return "Comments: None";
  const shown = comments.slice(-COMMENT_LIMIT);
  const body = shown
    .map(
      (c) =>
        `  #${c.id} [${c.created?.slice(0, 10)}] ${c.author?.displayName || "Unknown"}: ${c.body}`,
    )
    .join("\n");
  // Jira can also cap the inline list, so trust its total over what arrived.
  const all = Math.max(total, comments.length);
  const count =
    shown.length < all ? `${shown.length} most recent of ${all}` : all;
  return `Comments (${count}):\n${body}`;
};

// The newest worklogs are the ones people come to fix.
const formatWorklogs = async (jira, {worklogs = [], total = 0} = {}) => {
  if (!worklogs.length) return "Worklogs: None";
  const shown = worklogs.slice(-COMMENT_LIMIT);
  const types = await Promise.all(shown.map((w) => worklogTypes(jira, w.id)));
  const body = shown
    .map(
      (w, i) =>
        `  #${w.id} [${w.started?.slice(0, 10)}] ${w.author?.displayName || "Unknown"} ${w.timeSpent} ${types[i]}${w.comment ? `: ${w.comment}` : ""}`,
    )
    .join("\n");
  const all = Math.max(total, worklogs.length);
  const count =
    shown.length < all ? `${shown.length} most recent of ${all}` : all;
  return `Worklogs (${count}):\n${body}`;
};

const readTicket = async (
  jira,
  download,
  ticket_id,
  {
    include_comments = false,
    include_images = false,
    include_worklogs = false,
    image_limit = IMAGE_LIMIT,
    custom_fields = [],
  },
) => {
  // shortcut: re-reads /field per ticket in a batch; hoist it if batches of custom fields get slow.
  const custom = custom_fields.length
    ? await fieldsByName(jira, custom_fields)
    : [];
  // Without ?fields= Jira returns every field, inline comments and worklogs included.
  const fields = [
    "summary,status,issuetype,parent,assignee,reporter,priority,duedate,timetracking",
    `labels,description,subtasks,attachment,${START_DATE_FIELD}`,
    `components,fixVersions,created,updated,resolutiondate,${STORY_POINTS_FIELD},${SPRINT_FIELD}`,
    "aggregatetimeoriginalestimate,aggregatetimeestimate,aggregatetimespent",
    include_comments ? "comment" : null,
    ...custom.map((c) => c.id),
  ]
    .filter(Boolean)
    .join(",");
  const issue = await jira("GET", `/issue/${ticket_id}?fields=${fields}`);
  const f = issue.fields;
  const subtasks = (f.subtasks || [])
    .map((s) => `  - ${s.key}: ${s.fields.summary}`)
    .join("\n");
  // Unset fields are omitted, not printed as "Not set": the caller pays tokens for every line.
  const line = (label, value) => (value ? `${label}: ${value}` : null);
  const hours = (seconds) =>
    seconds == null ? "not set" : `${+(seconds / 3600).toFixed(2)}h`;
  const attachments = f.attachment || [];
  const images = include_images
    ? await fetchImages(attachments, download, image_limit)
    : {blocks: [], notes: []};
  // Jira caps the inline worklog field and may drop the newest, so read the list from its endpoint.
  const worklogs = include_worklogs
    ? await formatWorklogs(
        jira,
        (await jira("GET", `/issue/${ticket_id}/worklog`)) ?? {},
      )
    : null;
  const text = [
    `Key: ${issue.key}`,
    `Summary: ${f.summary}`,
    `Status: ${f.status?.name}`,
    line("Type", f.issuetype?.name),
    line("Parent", f.parent?.key),
    `Assignee: ${f.assignee?.displayName || "Unassigned"}`,
    line("Reporter", f.reporter?.displayName),
    line("Priority", f.priority?.name),
    line("Start Date", f[START_DATE_FIELD]),
    line("Due Date", f.duedate),
    line("Story Points", showValue(f[STORY_POINTS_FIELD])),
    line("Sprint", showValue(f[SPRINT_FIELD])),
    line("Original Estimate", f.timetracking?.originalEstimate),
    line("Remaining Estimate", f.timetracking?.remainingEstimate),
    line("Time Spent", f.timetracking?.timeSpent),
    subtasks &&
      `Total with subtasks: estimated ${hours(f.aggregatetimeoriginalestimate)}, remaining ${hours(f.aggregatetimeestimate)}, spent ${hours(f.aggregatetimespent)}`,
    line("Labels", (f.labels || []).join(", ")),
    line("Components", showValue(f.components)),
    line("Fix Versions", showValue(f.fixVersions)),
    line("Created", f.created?.slice(0, 10)),
    line("Updated", f.updated?.slice(0, 10)),
    line("Resolved", f.resolutiondate?.slice(0, 10)),
    // Asked-for fields print even when empty, so "not set" is not mistaken for "not read".
    ...custom.map((c) => `${c.label}: ${showValue(f[c.id]) ?? "Not set"}`),
    f.description ? `Description:\n${f.description}` : null,
    subtasks ? `Subtasks:\n${subtasks}` : null,
    include_comments ? formatComments(f.comment) : null,
    worklogs,
    line(
      "Attachments",
      attachments
        .map((a) => {
          const meta = [
            `#${a.id}`,
            a.author?.displayName,
            a.created?.slice(0, 10),
          ];
          return `${a.filename} (${meta.filter(Boolean).join(", ")})`;
        })
        .join(", "),
    ),
    images.notes.length ? `Images:\n${images.notes.join("\n")}` : null,
  ]
    .filter(Boolean)
    .join("\n");
  if (!images.blocks.length) return text;
  return [{text, type: "text"}, ...images.blocks];
};

export const registerGetTicket = (
  server,
  jiraRequest,
  download = jiraDownload,
) => {
  defineTool(
    server,
    "get_ticket",
    {
      description:
        "Get full details of a Jira ticket by its key, or of several tickets at once with comma-separated keys (e.g. after search_tickets), including story points, sprint, estimates, time spent and dates; fields with no value are left out. Ask for the comments, worklogs, images or custom fields you will need in the first call: a second call returns the whole ticket again. For a single comment (a ?focusedCommentId= link), use get_comment instead.",
      inputSchema: z.object({
        custom_fields: z
          .array(z.string())
          .optional()
          .describe(
            'More fields to show, by name or ID, e.g. ["Defect Origin", "customfield_10006"]',
          ),
        image_limit: z
          .number()
          .int()
          .min(1)
          .max(IMAGE_LIMIT_MAX)
          .optional()
          .describe(
            `Max images to return with include_images (default ${IMAGE_LIMIT}, max ${IMAGE_LIMIT_MAX}); the total size cap still applies`,
          ),
        include_comments: z
          .boolean()
          .optional()
          .describe("Include the ticket's comments (default false)"),
        include_images: z
          .boolean()
          .optional()
          .describe(
            "Return image attachments (screenshots referenced as !name.png! in the description/comments) as viewable images (default false); one ticket key only",
          ),
        include_worklogs: z
          .boolean()
          .optional()
          .describe(
            "Include the ticket's worklogs with their IDs and WorklogPRO types (default false; one extra request plus one per worklog shown)",
          ),
        issue_key: z.string().optional().describe("Same as ticket_id"),
        key: z.string().optional().describe("Same as ticket_id"),
        ticket_id: z
          .string()
          .optional()
          .describe(
            "Jira issue key, e.g. PROJ-234, or several separated by commas",
          ),
        ticket_key: z.string().optional().describe("Same as ticket_id"),
        ticketId: z.string().optional().describe("Same as ticket_id"),
      }),
    },
    async ({issue_key, key, ticket_key, ticketId, ...rest}, jira) => {
      const {ticket_id = ticket_key ?? key ?? issue_key ?? ticketId, ...opts} =
        rest;
      if (!ticket_id) throw new Error("ticket_id is required, e.g. PROJ-234");
      const keys = [
        ...new Set(
          ticket_id
            .toUpperCase()
            .split(/[\s,]+/)
            .filter(Boolean),
        ),
      ];
      if (keys.length <= 1)
        return readTicket(jira, download, keys[0] ?? ticket_id, opts);
      // Up to 5 images per ticket would overrun the per-request image caps.
      if (opts.include_images)
        throw new Error(
          "include_images reads one ticket at a time; pass a single key",
        );
      return runBatch(
        keys,
        async (key) => `${await readTicket(jira, download, key, opts)}\n`,
      );
    },
    jiraRequest,
  );
};
