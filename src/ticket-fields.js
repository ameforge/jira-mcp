import {showSprint, sprintId} from "./sprints.js";

export const START_DATE_FIELD =
  process.env.JIRA_START_DATE_FIELD || "customfield_11300";
export const EPIC_LINK_FIELD =
  process.env.JIRA_EPIC_LINK_FIELD || "customfield_10001";

export const STORY_POINTS_FIELD =
  process.env.JIRA_STORY_POINTS_FIELD || "customfield_10006";
export const SPRINT_FIELD =
  process.env.JIRA_SPRINT_FIELD || "customfield_10000";

// Text, or null when unset: 0 is a value (0 points, nothing remaining) and must not read as unset.
export const showValue = (v) => {
  if (Array.isArray(v))
    return v.map(showValue).filter(Boolean).join(", ") || null;
  if (v == null || v === "") return null;
  if (typeof v !== "object") return showSprint(v) ?? String(v);
  const label = v.value ?? v.displayName ?? v.name ?? v.key;
  if (label != null) return String(label);
  return Object.keys(v).length ? JSON.stringify(v) : null;
};

export const READ_BACK_NOTE =
  "The result shows what Jira saved, so get_ticket is not needed to confirm it.";

export const clean = (text) => text.replace(/\r\n/g, "\n").trim();

export const textCheck = (sent, saved) => {
  if (typeof saved !== "string") return "saved text not returned";
  return clean(sent) === clean(saved)
    ? "text saved as sent"
    : "saved text differs from the text sent";
};

// Jira can answer 2xx to these and still ignore them (e.g. a sub-task conversion), so the saved value is compared.
const IGNORABLE = {
  issuetype: {
    hint: 'For a change between two standard types, use the Jira UI "Move" action.',
    label: "issue type",
    none: "",
  },
  parent: {
    hint: 'Only sub-tasks have a parent; to make it one, pass issue_type with a sub-task type (e.g. "Sub-task") together with parent_key.',
    label: "parent",
    none: "no parent",
  },
  [EPIC_LINK_FIELD]: {
    hint: "Epic Link can only be set on standard issue types (Story/Task/Bug), not on Sub-tasks or Epics themselves.",
    label: "Epic Link",
    none: "no epic",
  },
};

const nameOf = (v) => (typeof v === "string" ? v : (v?.name ?? v?.key));

/**
 * Throws when Jira ignored a sent field. A failed read is reported, not thrown: the write went through, and an error would invite a second one.
 * @param {Function} jira
 * @param {string} ticket_id
 * @param {string[]} ids
 * @param {Record<string, any>} [sent]
 */
export const readBack = async (jira, ticket_id, ids, sent = {}) => {
  // A select sent as {id} has no name to compare.
  const checked = ids.filter(
    (id) => id in IGNORABLE && nameOf(sent[id]) !== undefined,
  );
  let ignored;
  try {
    const {fields, names} = await jira(
      "GET",
      `/issue/${ticket_id}?fields=${ids.join(",")}&expand=names`,
    );
    const saved = (id) => nameOf(fields[id]) ?? "";
    // Jira matches type names and issue keys ignoring case, so "task" landing as "Task" is applied.
    const lost = checked.find(
      (id) => saved(id).toLowerCase() !== nameOf(sent[id]).toLowerCase(),
    );
    if (!lost) {
      const show = (id, value) =>
        `${names?.[id] ?? id}: ${showValue(value) ?? "Not set"}`;
      return ids
        .map((id) => {
          if (checked.includes(id))
            return `${IGNORABLE[id].label}: ${saved(id) || "Not set"}`;
          if (id === "description")
            return `Description: ${textCheck(sent.description, fields.description ?? "")}`;
          if (id !== "timetracking") return show(id, fields[id]);
          const {originalEstimate, remainingEstimate} =
            fields.timetracking ?? {};
          return `${show("Original Estimate", originalEstimate)}; ${show("Remaining Estimate", remainingEstimate)}`;
        })
        .join("; ");
    }
    const {hint, label, none} = IGNORABLE[lost];
    ignored = `${ticket_id} was updated, but Jira did not apply the ${label} change (still "${saved(lost) || none}"). ${hint}`;
  } catch (err) {
    const labels = checked.map((id) => IGNORABLE[id].label).join(" and ");
    return (
      `the write went through, do not repeat it, but reading it back failed (${err.message})` +
      (labels &&
        `; Jira may have ignored the new ${labels}, so check it with get_ticket, custom_fields ${JSON.stringify(checked)}`)
    );
  }
  throw new Error(ignored);
};

const SECONDS = /^(aggregate)?time(originalestimate|estimate|spent)$/;

export const fieldsByName = async (jira, names) => {
  // Jira's field list leaves out parent, though issues carry it.
  const all = [
    ...(await jira("GET", "/field")),
    {id: "parent", name: "Parent"},
  ];
  return names.flatMap((name) => {
    const wanted = name.trim().toLowerCase();
    const byId = all.find((f) => f.id.toLowerCase() === wanted);
    const named = all.filter((f) => f.name.toLowerCase() === wanted);
    // An app can add a custom field under a system field's name, e.g. "Original Estimate".
    const exact = byId ?? named.find((f) => !f.id.startsWith("customfield_"));
    const found = exact ? [exact] : named;
    // Jira ignores an unknown field ID, which would read as "unset".
    if (!found.length) {
      const similar = all
        .filter((f) => wanted && f.name.toLowerCase().includes(wanted))
        .slice(0, 10)
        .map((f) => `${f.name} (${f.id})`);
      throw new Error(
        `No Jira field named "${name}"` +
          (similar.length ? `. Similar: ${similar.join(", ")}` : ""),
      );
    }
    return found.map(({id, name: label}) => {
      if (SECONDS.test(id)) return {id, label: `${label} (seconds)`};
      return {id, label: found.length > 1 ? `${label} (${id})` : label};
    });
  });
};

// Field names map to ids per issue, and editmeta lists only what the edit screen and status allow.
export const resolveCustomFields = async (jira, ticket_id, custom_fields) => {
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
