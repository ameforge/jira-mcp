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

const clean = (text) => text.replace(/\r\n/g, "\n").trim();

export const textCheck = (sent, saved) => {
  if (typeof saved !== "string") return "saved text not returned";
  return clean(sent) === clean(saved)
    ? "text saved as sent"
    : "saved text differs from the text sent";
};

// A failed read is reported, not thrown: the write went through, and an error would invite a second one.
export const readBack = async (jira, ticket_id, ids, description) => {
  try {
    const {fields, names} = await jira(
      "GET",
      `/issue/${ticket_id}?fields=${ids.join(",")}&expand=names`,
    );
    const show = (id, value) =>
      `${names?.[id] ?? id}: ${showValue(value) ?? "Not set"}`;
    return ids
      .map((id) => {
        if (id === "description")
          return `Description: ${textCheck(description, fields.description ?? "")}`;
        if (id !== "timetracking") return show(id, fields[id]);
        const {originalEstimate, remainingEstimate} = fields.timetracking ?? {};
        return `${show("Original Estimate", originalEstimate)}; ${show("Remaining Estimate", remainingEstimate)}`;
      })
      .join("; ");
  } catch (err) {
    return `the write went through, do not repeat it, but reading it back failed (${err.message})`;
  }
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
