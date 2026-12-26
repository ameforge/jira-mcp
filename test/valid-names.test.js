import assert from "node:assert/strict";
import {test} from "node:test";
import {registerCreateTicket} from "../src/tools/ticket/create.js";
import {registerSearchTickets} from "../src/tools/ticket/search.js";
import {registerUpdateTicket} from "../src/tools/ticket/update.js";
import {fakeServer} from "./helpers/fake-server.js";

// Error texts are the ones Jira Data Center returned in real sessions.
const ISSUE_TYPE_JQL = `Jira API 400: {"errorMessages":["The value 'QA-Subtask' does not exist for the field 'issuetype'."],"errors":{}}`;
const PRIORITY_JQL = `Jira API 400: {"errorMessages":["The value 'Highest' does not exist for the field 'priority'."],"errors":{}}`;
const ASSIGNEE_JQL = `Jira API 400: {"errorMessages":["The value 'Nguyen Van A' does not exist for the field 'assignee'."],"errors":{}}`;
const OPTION_JQL = `Jira API 400: {"errorMessages":["The option 'Requirement' for field 'Root Cause' does not exist."],"errors":{}}`;
const NO_TIMETRACKING = `Jira API 400: {"errorMessages":[],"errors":{"timetracking":"Field 'timetracking' cannot be set. It is not on the appropriate screen, or unknown."}}`;
const ISSUE_TYPE_FIELD = `Jira API 400: {"errorMessages":[],"errors":{"issuetype":"Could not find issuetype by id or name."}}`;

const UPDATE_PLAN = "/issue/PROJ-12?fields=issuetype,status,project";
const LOOKUPS = {
  [UPDATE_PLAN]: {
    fields: {
      issuetype: {id: "1", name: "Task", subtask: false},
      project: {key: "PROJ"},
      status: {name: "Open"},
    },
    id: "12",
  },
  "/issuetype": [{name: "Task"}, {name: "QA Sub-Task"}, {name: "Task"}],
  "/jql/autocompletedata/suggestions?fieldName=Root+Cause&fieldValue=": {
    results: [
      {
        displayName: "Functional requirements",
        value: '"Functional requirements"',
      },
      {displayName: "Design", value: "Design"},
    ],
  },
  "/priority": [{name: "High"}, {name: "Low"}],
  "/project/PROJ": {issueTypes: [{name: "Story"}, {name: "QA Sub-Task"}]},
  "/user/search?maxResults=10&username=Nguyen+Van+A": [
    {displayName: "Nguyen Van A", name: "anv"},
  ],
};

const call = async (register, name, args, jiraError) => {
  const server = fakeServer();
  const lookups = [];
  register(server, async (_method, path) => {
    if (LOOKUPS[path]) {
      lookups.push(path);
      return LOOKUPS[path];
    }
    throw new Error(jiraError);
  });
  const result = await server.tools.get(name)(args);
  return {lookups, text: result.content[0].text};
};

for (const [register, name, args, jiraError, lookup, valid] of [
  [
    registerSearchTickets,
    "search_tickets",
    {jql: 'issuetype = "QA-Subtask"'},
    ISSUE_TYPE_JQL,
    "/issuetype",
    "Valid issue types: Task, QA Sub-Task",
  ],
  [
    registerSearchTickets,
    "search_tickets",
    {jql: "priority = Highest"},
    PRIORITY_JQL,
    "/priority",
    "Valid priorities: High, Low",
  ],
  [
    registerSearchTickets,
    "search_tickets",
    {jql: 'assignee = "Nguyen Van A"'},
    ASSIGNEE_JQL,
    "/user/search?maxResults=10&username=Nguyen+Van+A",
    "Valid users (JQL takes the username): anv (Nguyen Van A)",
  ],
  [
    registerSearchTickets,
    "search_tickets",
    {jql: '"Root Cause" = Requirement'},
    OPTION_JQL,
    "/jql/autocompletedata/suggestions?fieldName=Root+Cause&fieldValue=",
    'Valid values (Jira suggests at most 15, quoted as JQL takes them): "Functional requirements", Design',
  ],
  [
    registerCreateTicket,
    "create_ticket",
    {issue_type: "QA-Subtask", project: "PROJ", summary: "x"},
    ISSUE_TYPE_FIELD,
    "/project/PROJ",
    "Valid issue types: Story, QA Sub-Task",
  ],
  [
    registerUpdateTicket,
    "update_ticket",
    {issue_type: "QA-Subtask", ticket_id: "PROJ-12"},
    ISSUE_TYPE_FIELD,
    // Planning the type change reads the ticket and its project first.
    [UPDATE_PLAN, "/project/PROJ", "/project/PROJ"],
    "Valid issue types: Story, QA Sub-Task",
  ],
]) {
  test(`${name} lists the valid names for ${lookup}`, async () => {
    const r = await call(register, name, args, jiraError);
    assert.equal(r.text, `${jiraError}\n${valid}`);
    assert.deepEqual(r.lookups, [lookup].flat());
  });
}

test("an unrelated Jira error passes through without a lookup", async () => {
  const err = `Jira API 400: {"errorMessages":["Not able to sort using field 'parent'."],"errors":{}}`;
  const r = await call(
    registerSearchTickets,
    "search_tickets",
    {jql: "x"},
    err,
  );
  assert.equal(r.text, err);
  assert.deepEqual(r.lookups, []);
});

test("update_ticket clears a date given as an empty string", async () => {
  const server = fakeServer();
  const bodies = [];
  registerUpdateTicket(server, async (method, _p, body) => {
    if (method === "PUT") bodies.push(body);
    return null;
  });
  await server.tools.get("update_ticket")({
    due_date: "",
    start_date: "",
    ticket_id: "PROJ-1",
  });
  assert.deepEqual(bodies, [
    {fields: {customfield_11300: null, duedate: null}},
  ]);
});

test("update_ticket says why Jira refuses an estimate", async () => {
  const r = await call(
    registerUpdateTicket,
    "update_ticket",
    {original_estimate: "2h", ticket_id: "PROJ-1"},
    NO_TIMETRACKING,
  );
  assert.match(r.text, /no Time Tracking field/);
});
