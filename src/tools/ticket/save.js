import {EPIC_LINK_FIELD, readBack} from "../../ticket-fields.js";
import {estimateHint, withIssueTypes} from "../../valid-names.js";
import {changeTypeByWizard} from "./change-type.js";
import {moveSubtaskParent} from "./move-subtask.js";

/**
 * Saves over REST and the Jira wizards, and returns what Jira holds afterwards.
 * @param {Function} jira
 * @param {typeof import("../../web-form.js").formSession} forms
 * @param {string} ticket_id
 * @param {{fields: Record<string, any>, update?: object}} body
 * @param {{allow_field_loss?: boolean, epic_key?: string}} [opts]
 */
export const saveTicket = async (
  jira,
  forms,
  ticket_id,
  body,
  {allow_field_loss, epic_key} = {},
) => {
  const type = body.fields.issuetype?.name;
  const parent = body.fields.parent?.key;
  const fields = {...body.fields};
  const changed = [];
  try {
    // REST rejects a type change to a sub-task type and ignores one from it, so that goes via the wizard.
    // It runs first so its "nothing was changed" stays true, and because converting sets the parent.
    if (
      type !== undefined &&
      (await changeTypeByWizard(
        jira,
        forms,
        ticket_id,
        type,
        parent,
        allow_field_loss,
      ))
    ) {
      delete fields.issuetype;
      delete fields.parent;
      changed.push(`issue type to "${type}"`);
    }
    if (
      parent !== undefined &&
      (await moveSubtaskParent(jira, forms, ticket_id, parent))
    ) {
      changed.push(`parent to ${parent}`);
    }
    if (Object.keys(fields).length || body.update) {
      await withIssueTypes(
        () => jira("PUT", `/issue/${ticket_id}`, {...body, fields}),
        jira,
        ticket_id.replace(/-\d+$/, ""),
      );
    }
  } catch (err) {
    const hint = estimateHint(err.message);
    if (hint) err.message += `\n${hint}`;
    if (!changed.length) throw err;
    throw new Error(
      `${ticket_id}: changed ${changed.join(" and ")}, but the other fields were not saved: ${err.message}`,
    );
  }

  const ids = Object.keys(body.fields);
  if (body.update) ids.push("timetracking");
  // custom_fields can set another field under the default Epic Link ID, so only epic_key is compared.
  return readBack(jira, ticket_id, ids, {
    ...body.fields,
    [EPIC_LINK_FIELD]: epic_key,
  });
};
