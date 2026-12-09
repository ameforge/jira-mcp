import {z} from "zod";
import {runBatch} from "../../batch.js";
import {defineTool} from "../../define-tool.js";
import {EPIC_LINK_FIELD, START_DATE_FIELD} from "../../ticket-fields.js";
import {estimateHint, withIssueTypes} from "../../valid-names.js";
import {formSession} from "../../web-form.js";
import {sprintId} from "../sprint/move.js";
import {planTypeChange, runTypeWizard} from "./change-type.js";
import {moveSubtaskParent} from "./move-subtask.js";

// Jira REST silently ignores some field writes (e.g. sub-task conversions), so re-read and compare.
const verifyFieldApplied = async (
  jira,
  ticket_id,
  {expected, field, hint, label, noneText = "", readActual},
) => {
  const check = await jira("GET", `/issue/${ticket_id}?fields=${field}`);
  const actual = readActual(check.fields);
  // Jira matches type names and issue keys ignoring case, so "task" landing as "Task" is applied.
  if (actual?.toLowerCase() !== expected.toLowerCase()) {
    throw new Error(
      `${ticket_id} was updated, but Jira did not apply the ${label} change ` +
        `(still "${actual || noneText}"). ${hint}`,
    );
  }
};

// Field names map to ids per issue, and editmeta lists only what the edit screen and status allow.
const resolveCustomFields = async (jira, ticket_id, custom_fields) => {
  const {fields: meta = {}} =
    (await jira("GET", `/issue/${ticket_id}/editmeta`)) ?? {};
  const byName = new Map(
    Object.entries(meta).map(([id, m]) => [m.name.toLowerCase(), {...m, id}]),
  );
  const entries = await Promise.all(
    Object.entries(custom_fields).map(async ([name, value]) => {
      const field = byName.get(name.toLowerCase());
      if (!field) {
        throw new Error(
          `"${name}" is not editable on ${ticket_id}: the field is not on its edit screen, or its status blocks edits.`,
        );
      }
      if (value === "") return [field.id, null];
      if (field.schema?.custom?.endsWith(":gh-sprint")) {
        const project = ticket_id.split("-")[0].toUpperCase();
        return [field.id, (await sprintId(jira, project, value)).id];
      }
      if (field.schema?.type === "number") {
        const number = Number(value);
        if (Number.isNaN(number)) {
          throw new Error(
            `"${value}" is not a number, and ${field.name} takes a number.`,
          );
        }
        return [field.id, number];
      }
      if (!field.allowedValues) return [field.id, value];
      const label = (o) => o.value ?? o.name;
      const option = field.allowedValues.find(
        (o) => label(o)?.toLowerCase() === String(value).toLowerCase(),
      );
      if (!option) {
        throw new Error(
          `"${value}" is not a valid ${field.name}. Valid values: ${field.allowedValues.map(label).join(", ")}`,
        );
      }
      return [field.id, {id: option.id}];
    }),
  );
  return Object.fromEntries(entries);
};

// Type and parent changes open an interactive Jira wizard per ticket, so bulk updates leave them out.
const BULK_OMIT = /** @type {const} */ ({
  allow_field_loss: true,
  description: true,
  implementation_notes: true,
  issue_type: true,
  parent_key: true,
  summary: true,
  ticket_id: true,
});

export const registerUpdateTicket = (
  server,
  jiraRequest,
  forms = formSession,
) => {
  const schema = z.object({
    allow_field_loss: z
      .boolean()
      .optional()
      .describe(
        "With issue_type: let the type change delete field values the new type cannot hold. Without it, the change stops instead.",
      ),
    assignee: z
      .string()
      .optional()
      .describe("Username to assign, or empty string to unassign"),
    custom_fields: z
      .record(z.string(), z.union([z.string(), z.number()]))
      .optional()
      .describe(
        'Custom fields by name, e.g. {"Defect Origin": "Integration Issue", "Story Points": 13}. Select values are checked against the allowed list, number fields are sent as numbers; empty string clears.',
      ),
    description: z.string().optional().describe("Replace full description"),
    due_date: z
      .string()
      .optional()
      .describe("Due date YYYY-MM-DD, or empty string to clear"),
    epic_key: z
      .string()
      .optional()
      .describe(
        "Epic ticket key to set as this issue's Epic Link (shows under " +
          'the Epic\'s "Issues in Epic" panel, not Linked Issues)',
      ),
    fix_versions: z
      .array(z.string())
      .optional()
      .describe(
        'Fix Version/s names to set, replacing the current ones, e.g. ["Release_08/12/2026"]; empty array clears',
      ),
    implementation_notes: z
      .string()
      .optional()
      .describe("Append implementation notes to description"),
    issue_type: z
      .string()
      .optional()
      .describe(
        'Issue type name exactly as defined in the project, e.g. Story, Task, Bug, Sub-task, or a custom type like "QA Sub-Task"',
      ),
    labels: z.array(z.string()).optional().describe("Labels to set"),
    original_estimate: z
      .string()
      .optional()
      .describe('Time estimate e.g. "2h", "1d 4h"'),
    parent_key: z
      .string()
      .optional()
      .describe(
        "Parent ticket key for any sub-task type (Sub-task or a custom one)",
      ),
    priority: z
      .string()
      .optional()
      .describe('Priority name, e.g. "High", "Medium", "Low"'),
    start_date: z
      .string()
      .optional()
      .describe("Start date YYYY-MM-DD, or empty string to clear"),
    summary: z.string().optional().describe("Replace ticket summary/title"),
    ticket_id: z.string().describe("Jira issue key, e.g. PROJ-234"),
  });

  const updateOne = async (
    {
      ticket_id,
      allow_field_loss,
      summary,
      description,
      implementation_notes,
      issue_type,
      parent_key,
      epic_key,
      fix_versions,
      labels,
      due_date,
      start_date,
      original_estimate,
      assignee,
      priority,
      custom_fields,
    },
    jira,
  ) => {
    const fields = {};

    if (summary !== undefined) fields.summary = summary;
    if (description !== undefined) fields.description = description;
    if (assignee !== undefined) {
      fields.assignee = assignee ? {name: assignee} : null;
    }

    if (implementation_notes !== undefined) {
      // Append to a description passed in the same call, not the stored one.
      const existing =
        description ??
        ((await jira("GET", `/issue/${ticket_id}?fields=description`)).fields
          .description ||
          "");
      fields.description = `${existing}\n\n--- Implementation Notes ---\n${implementation_notes}`;
    }

    if (issue_type !== undefined) fields.issuetype = {name: issue_type};
    if (priority !== undefined) fields.priority = {name: priority};
    if (parent_key !== undefined) fields.parent = {key: parent_key};
    if (epic_key !== undefined) fields[EPIC_LINK_FIELD] = epic_key;
    if (labels !== undefined) fields.labels = labels;
    if (fix_versions !== undefined) {
      fields.fixVersions = fix_versions.map((name) => ({name}));
    }
    // Jira cannot parse "" as a date; null is how it clears one.
    if (due_date !== undefined) fields.duedate = due_date || null;
    if (custom_fields !== undefined) {
      Object.assign(
        fields,
        await resolveCustomFields(jira, ticket_id, custom_fields),
      );
    }
    if (start_date !== undefined) fields[START_DATE_FIELD] = start_date || null;

    const body = {fields};

    if (original_estimate !== undefined) {
      body.update = {
        timetracking: [{edit: {originalEstimate: original_estimate}}],
      };
    }

    if (Object.keys(fields).length === 0 && !body.update) {
      throw new Error("No fields provided to update");
    }

    // REST rejects a type change to a sub-task type and ignores one from it, so that goes via the wizard.
    const typePlan =
      issue_type !== undefined &&
      (await planTypeChange(jira, ticket_id, issue_type, parent_key));
    if (typePlan) {
      delete fields.issuetype;
      delete fields.parent;
    }

    // Wizards precede the PUT so "nothing was changed" stays true; type first: converting sets the parent.
    const changed = [];
    if (typePlan) {
      await runTypeWizard(forms, typePlan, allow_field_loss);
      changed.push(`issue type to "${issue_type}"`);
    }
    if (parent_key !== undefined) {
      const {id, fields: current} = await jira(
        "GET",
        `/issue/${ticket_id}?fields=parent`,
      );
      // A sub-task keeps its old parent after the PUT; Jira only re-parents it through the Move form.
      if (
        current.parent &&
        current.parent.key.toLowerCase() !== parent_key.toLowerCase()
      ) {
        await moveSubtaskParent(forms, id, parent_key);
        changed.push(`parent to ${parent_key}`);
      }
    }

    if (Object.keys(fields).length > 0 || body.update) {
      await withIssueTypes(
        () => jira("PUT", `/issue/${ticket_id}`, body),
        jira,
        ticket_id.replace(/-\d+$/, ""),
      ).catch((err) => {
        const hint = estimateHint(err.message);
        if (hint) err.message += `\n${hint}`;
        if (!changed.length) throw err;
        throw new Error(
          `${ticket_id}: changed ${changed.join(" and ")}, but the other fields were not saved: ${err.message}`,
        );
      });
    }

    if (issue_type !== undefined) {
      await verifyFieldApplied(jira, ticket_id, {
        expected: issue_type,
        field: "issuetype",
        hint: 'For a change between two standard types, use the Jira UI "Move" action.',
        label: "issue type",
        readActual: (f) => f.issuetype.name,
      });
    }

    if (parent_key !== undefined) {
      await verifyFieldApplied(jira, ticket_id, {
        expected: parent_key,
        field: "parent",
        hint: 'Only sub-tasks have a parent; to make it one, pass issue_type with a sub-task type (e.g. "Sub-task") together with parent_key.',
        label: "parent",
        noneText: "no parent",
        readActual: (f) => f.parent?.key,
      });
    }

    if (epic_key !== undefined) {
      await verifyFieldApplied(jira, ticket_id, {
        expected: epic_key,
        field: EPIC_LINK_FIELD,
        hint: "Epic Link can only be set on standard issue types (Story/Task/Bug), not on Sub-tasks or Epics themselves.",
        label: "Epic Link",
        noneText: "no epic",
        readActual: (f) => f[EPIC_LINK_FIELD],
      });
    }

    return `${ticket_id} updated successfully`;
  };

  defineTool(
    server,
    "update_ticket",
    {
      description:
        "Update fields of a Jira ticket. Changing issue_type to or from a " +
        "sub-task type, or parent_key of an existing sub-task, goes through " +
        "Jira's Move/Convert wizards; converting to a sub-task needs parent_key. " +
        "It stops instead of deleting field values the new type cannot hold, " +
        "unless allow_field_loss is true.",
      inputSchema: schema,
    },
    updateOne,
    jiraRequest,
  );

  defineTool(
    server,
    "update_tickets",
    {
      description:
        "Apply the same field values (assignee, priority, labels, fix_versions, dates, estimate, epic_key, custom_fields) to several Jira tickets. Tickets are processed in order; a failure on one does not stop the rest, and the result lists each ticket's outcome. Use update_ticket for per ticket text or type changes.",
      inputSchema: schema.omit(BULK_OMIT).extend({
        ticket_ids: z
          .array(z.string())
          .min(1)
          .describe('Issue keys, e.g. ["PROJ-1", "PROJ-2"]'),
      }),
    },
    ({ticket_ids, ...fields}, jira) => {
      // The schema drops these too; this guard covers callers that skip schema validation.
      const banned = Object.keys(fields).filter((k) => k in BULK_OMIT);
      if (banned.length) {
        throw new Error(
          `${banned.join(", ")} not supported by update_tickets; use update_ticket`,
        );
      }
      return runBatch(ticket_ids, (key) =>
        updateOne(/** @type {any} */ ({...fields, ticket_id: key}), jira),
      );
    },
    jiraRequest,
  );
};
