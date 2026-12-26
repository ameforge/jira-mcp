import {sprintId} from "./sprints.js";

export const START_DATE_FIELD =
  process.env.JIRA_START_DATE_FIELD || "customfield_11300";
export const EPIC_LINK_FIELD =
  process.env.JIRA_EPIC_LINK_FIELD || "customfield_10001";

export const showValue = (v) =>
  Array.isArray(v)
    ? v.map(showValue).join(", ")
    : (v?.value ?? v?.displayName ?? v?.name ?? v);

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
      `${names?.[id] ?? id}: ${String(showValue(value) ?? "") || "Not set"}`;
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

export const customFieldsByName = async (jira, names) => {
  const all = await jira("GET", "/field");
  return names.map((name) => {
    const field = all.find((f) => f.name.toLowerCase() === name.toLowerCase());
    if (!field) throw new Error(`No Jira field named "${name}"`);
    return field;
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
