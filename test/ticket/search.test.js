import assert from "node:assert/strict";
import {test} from "node:test";
import {registerSearchTickets} from "../../src/tools/ticket/search.js";
import {fakeServer} from "../helpers/fake-server.js";

const issue = (key, fields) => ({
  fields: {status: {name: "Open"}, summary: `S-${key}`, ...fields},
  key,
});

const search = (issues) => {
  const server = fakeServer();
  registerSearchTickets(server, async () => ({
    issues,
    total: issues.length,
  }));
  return server.tools.get("search_tickets");
};

test("search_tickets drops columns that are empty for every row", async () => {
  const call = search([issue("PROJ-1"), issue("PROJ-2")]);
  const text = (await call({jql: "project = PROJ"})).content[0].text;

  assert.match(text, /^KEY \| Summary \| Status \| Assignee$/m);
  assert.match(text, /^PROJ-1 \| S-PROJ-1 \| Open \| Unassigned$/m);
  // Named once so the caller can tell "nobody set one" from "not available".
  assert.match(
    text,
    /Unset for every row: Priority, Parent, Start Date, Due Date, Original Estimate/,
  );
});

test("search_tickets keeps a column when any single row fills it", async () => {
  const call = search([
    issue("PROJ-1"),
    issue("PROJ-2", {duedate: "2026-02-01"}),
  ]);
  const text = (await call({jql: "project = PROJ"})).content[0].text;

  assert.match(text, /^KEY \| Summary \| Status \| Assignee \| Due Date$/m);
  assert.match(text, /^PROJ-1 \| S-PROJ-1 \| Open \| Unassigned \| -$/m);
  assert.match(
    text,
    /^PROJ-2 \| S-PROJ-2 \| Open \| Unassigned \| 2026-02-01$/m,
  );
});

test("search_tickets states a column shared by every row once, not per row", async () => {
  const call = search([
    issue("PROJ-1", {priority: {name: "High"}}),
    issue("PROJ-2", {priority: {name: "High"}}),
    issue("PROJ-3", {priority: {name: "High"}}),
  ]);
  const text = (await call({jql: "project = PROJ"})).content[0].text;

  assert.match(text, /All: Status=Open, Assignee=Unassigned, Priority=High/);
  assert.match(text, /^KEY \| Summary$/m);
  assert.match(text, /^PROJ-1 \| S-PROJ-1$/m);
});

test("search_tickets keeps a partly-filled column out of the shared line", async () => {
  const call = search([
    issue("PROJ-1", {parent: {key: "PROJ-9"}}),
    issue("PROJ-2", {parent: {key: "PROJ-9"}}),
    issue("PROJ-3"),
  ]);
  const text = (await call({jql: "project = PROJ"})).content[0].text;

  assert.doesNotMatch(text, /All:.*Parent/);
  assert.match(text, /^KEY \| Summary \| Parent$/m);
  assert.match(text, /^PROJ-3 \| S-PROJ-3 \| -$/m);
});

test("search_tickets reports an empty result set", async () => {
  const text = (await search([])({jql: "project = NOPE"})).content[0].text;
  assert.equal(text, "No issues found");
});

const sprint = (id, state, endDate) =>
  `com.atlassian.greenhopper.service.sprint.Sprint@1f[id=${id},rapidViewId=2,state=${state},name=S${id},startDate=2026-11-02T05:00:00.000Z,endDate=${endDate}T12:00:00.000Z,completeDate=<null>,sequence=${id},goal=]`;

test("search_tickets shows the type and labels by default", async () => {
  const call = search([
    issue("PROJ-1", {issuetype: {name: "Bug"}, labels: ["be", "r1"]}),
    issue("PROJ-2", {issuetype: {name: "Story"}, labels: []}),
  ]);
  const text = (await call({jql: "project = PROJ"})).content[0].text;

  assert.match(
    text,
    /^PROJ-1 \| S-PROJ-1 \| Open \| Unassigned \| Bug \| be, r1$/m,
  );
  assert.match(
    text,
    /^PROJ-2 \| S-PROJ-2 \| Open \| Unassigned \| Story \| -$/m,
  );
});

const FIELD_LIST = [
  {id: "customfield_10000", name: "Sprint"},
  {id: "customfield_10006", name: "Story Points"},
  {id: "customfield_10501", name: "Original Estimate"},
  {id: "timeoriginalestimate", name: "Original Estimate"},
  {id: "customfield_10106", name: "Velocity Points"},
  {id: "customfield_11301", name: "End date"},
  {id: "customfield_10321", name: "End date"},
  {id: "environment", name: "Environment"},
];

const searchFields = async (fields, issues) => {
  const server = fakeServer();
  const asked = [];
  registerSearchTickets(server, async (_method, path) => {
    if (path === "/field") return FIELD_LIST;
    asked.push(new URLSearchParams(path.split("?")[1]).get("fields"));
    return {issues, total: issues.length};
  });
  const result = await server.tools.get("search_tickets")({
    fields,
    jql: "project = PROJ",
  });
  return {asked, result, text: result.content[0].text};
};

test("search_tickets shows points and the sprint each ticket is in now", async () => {
  const {text} = await searchFields(
    ["Story Points", "Sprint"],
    [
      issue("PROJ-1", {
        customfield_10000: [
          sprint(12, "ACTIVE", "2026-11-13"),
          // Closed early: its planned end is past the active sprint's.
          sprint(11, "CLOSED", "2026-11-20"),
        ],
        customfield_10006: 0,
      }),
      issue("PROJ-2", {
        customfield_10000: [
          sprint(11, "CLOSED", "2026-10-30"),
          sprint(10, "CLOSED", "2026-10-16"),
        ],
      }),
    ],
  );

  assert.match(
    text,
    /^PROJ-1 \| 0 \| S12 \(12, active, 2026-11-02 to 2026-11-13\)$/m,
  );
  assert.match(
    text,
    /^PROJ-2 \| - \| S11 \(11, closed, 2026-11-02 to 2026-10-30\)$/m,
  );
});

test("search_tickets returns exactly the fields asked for, by name or ID", async () => {
  const {asked, text} = await searchFields(
    [
      "original estimate",
      "customfield_10106",
      "End date",
      "parent",
      "Environment",
    ],
    [
      {
        fields: {
          customfield_10106: 5,
          customfield_10321: "2026-02-01",
          environment: "line 1\r\nline 2",
          parent: {key: "PROJ-9"},
          timeoriginalestimate: 14400,
        },
        key: "PROJ-1",
      },
    ],
  );
  assert.deepEqual(asked, [
    "timeoriginalestimate,customfield_10106,customfield_11301,customfield_10321,parent,environment",
  ]);
  assert.equal(
    text,
    [
      "Found 1 issue(s) (showing 1). Unset for every row: End date (customfield_11301)\n",
      "KEY | Original Estimate (seconds) | Velocity Points | End date (customfield_10321) | Parent | Environment",
      "PROJ-1 | 14400 | 5 | 2026-02-01 | PROJ-9 | line 1 line 2",
    ].join("\n"),
  );
});

test("search_tickets rejects an unknown field and names similar ones", async () => {
  const {asked, result, text} = await searchFields(["Point"], []);
  assert.equal(result.isError, true);
  assert.match(text, /No Jira field named "Point"/);
  assert.match(text, /Velocity Points \(customfield_10106\)/);
  assert.deepEqual(asked, []);
});
