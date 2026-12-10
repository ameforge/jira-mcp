import {parseForm} from "../../web-form.js";

const MAX_STEPS = 8;
const runWizard = async (
  forms,
  startPath,
  answers,
  currentStatus,
  ticketId,
  allowFieldLoss,
) => {
  const session = forms();
  let page = await session.open(`/secure/${startPath}`);
  for (let step = 0; step < MAX_STEPS && !page.done; step++) {
    const form = parseForm(page.html);
    if (!form) {
      const why = page.errors;
      throw new Error(
        `Jira did not open the issue type wizard for ${ticketId} (HTTP ${page.status})` +
          (why ? `: ${why}` : "") +
          "; nothing was changed",
      );
    }
    for (const [name, value] of Object.entries(answers)) {
      if (form.fields.has(name)) form.fields.set(name, value);
    }
    // Jira shows a status select only when the new workflow lacks the status; the user must pick one.
    const status = [...form.selects].find(([name]) => /status/i.test(name));
    if (status) {
      throw new Error(
        `The new issue type's workflow has no "${currentStatus}" status for ${ticketId}; ` +
          `change it in the Jira UI and pick one of: ${status[1].map((o) => o.text).join(", ")}. Nothing was changed.`,
      );
    }
    const [submitName, submitValue] = form.submit;
    const finishing = /^(finish|move)$/i.test(submitValue);
    // Jira deletes the confirm page's "Removed fields" values on Finish, so go past it only on opt-in.
    if (finishing && !allowFieldLoss && /Removed fields/i.test(form.text)) {
      const removed = form.text.match(/Removed fields(.*?)(Cancel|$)/i)?.[1];
      throw new Error(
        `Changing the issue type of ${ticketId} would delete field values (${removed?.trim()}). ` +
          "Nothing was changed; pass allow_field_loss: true if losing them is intended.",
      );
    }
    const body = new URLSearchParams([...form.fields]);
    if (submitName) body.set(submitName, submitValue);
    const next = await session.submit(
      new URL(form.action, page.url).href,
      body,
    );
    // Jira answers a failed step (e.g. a missing required field) by rendering the same form again.
    if (!next.done && parseForm(next.html)?.action === form.action) {
      throw new Error(
        `Jira stopped the issue type change of ${ticketId}: ${next.errors || "the step did not advance"}. Nothing was changed.`,
      );
    }
    page = next;
  }
  if (!page.done) {
    throw new Error(
      `The issue type wizard for ${ticketId} did not finish within ${MAX_STEPS} steps`,
    );
  }
};

/**
 * @param {Function} jira
 * @param {string} ticketId
 * @param {string} typeName
 * @param {string} [parentKey]
 */
const planTypeChange = async (jira, ticketId, typeName, parentKey) => {
  const issue = await jira(
    "GET",
    `/issue/${ticketId}?fields=issuetype,status,project`,
  );
  const {issuetype, project, status} = issue.fields;
  const {issueTypes} = await jira("GET", `/project/${project.key}`);
  const target = issueTypes.find(
    (t) => t.name.toLowerCase() === typeName.toLowerCase(),
  );
  // An unknown name goes to REST, whose rejection lists the valid types.
  if (
    !target ||
    issuetype.id === target.id ||
    !(issuetype.subtask || target.subtask)
  ) {
    return null;
  }
  let start;
  const answers = {issuetype: target.id};
  if (issuetype.subtask && target.subtask) {
    start = `MoveSubTaskChooseOperation!default.jspa?id=${issue.id}`;
    answers.operation = "move.subtask.type.operation.name";
  } else if (issuetype.subtask) {
    start = `ConvertSubTask.jspa?id=${issue.id}`;
  } else {
    if (!parentKey) {
      throw new Error(
        `Converting ${ticketId} to "${target.name}" needs parent_key: a sub-task must have a parent`,
      );
    }
    start = `ConvertIssue.jspa?id=${issue.id}`;
    answers.parentIssueKey = parentKey;
  }
  return {answers, start, status: status.name, ticketId};
};

/**
 * @param {Function} jira
 * @param {typeof import("../../web-form.js").formSession} forms
 * @param {string} ticketId
 * @param {string} typeName
 * @param {string} [parentKey]
 * @param {boolean} [allowFieldLoss]
 */
export const changeTypeByWizard = async (
  jira,
  forms,
  ticketId,
  typeName,
  parentKey,
  allowFieldLoss,
) => {
  const plan = await planTypeChange(jira, ticketId, typeName, parentKey);
  if (!plan) return false;
  const {answers, start, status} = plan;
  await runWizard(forms, start, answers, status, ticketId, allowFieldLoss);
  return true;
};
