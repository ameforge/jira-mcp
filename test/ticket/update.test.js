import assert from "node:assert/strict";
import {test} from "node:test";
import {registerUpdateTicket} from "../../src/tools/ticket/update.js";
import {fakeForms, fakeServer} from "../helpers/fake-server.js";

test("update_ticket rejects an empty update", async () => {
  const server = fakeServer();
  registerUpdateTicket(server, async () => {
    throw new Error("jiraRequest should not be called");
  });

  const result = await server.tools.get("update_ticket")({
    ticket_id: "PROJ-1",
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /No fields provided to update/);
});

test("update_ticket succeeds when Jira applies the requested parent", async () => {
  const server = fakeServer();
  const calls = [];
  const fakeJira = async (method, path) => {
    calls.push(`${method} ${path}`);
    if (method === "PUT") return null;
    return {fields: {parent: {key: "PROJ-9"}}};
  };
  registerUpdateTicket(server, fakeJira);

  const result = await server.tools.get("update_ticket")({
    parent_key: "PROJ-9",
    ticket_id: "PROJ-1",
  });
  assert.equal(
    result.content[0].text,
    "PROJ-1 updated successfully. Saved in Jira: parent: PROJ-9",
  );
  assert.deepEqual(calls, [
    "GET /issue/PROJ-1?fields=parent",
    "PUT /issue/PROJ-1",
    "GET /issue/PROJ-1?fields=parent&expand=names",
  ]);
});

test("update_ticket reports Jira's silent rejection of a Sub-task parent change", async () => {
  const server = fakeServer();
  const fakeJira = async (method) => {
    if (method === "PUT") return null;
    return {fields: {parent: undefined}};
  };
  registerUpdateTicket(server, fakeJira);

  const result = await server.tools.get("update_ticket")({
    parent_key: "PROJ-9",
    ticket_id: "PROJ-1",
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /still "no parent"/);
  assert.match(result.content[0].text, /pass issue_type with a sub-task type/);
});

const moveForm = (submit = {done: true, redirected: true, status: 302}) =>
  fakeForms({
    "MoveSubTaskParent!default": {token: "TOK1"},
    "MoveSubTaskParent.jspa": submit,
  });

const reparentJira = (after, puts = []) => {
  let parent = "PROJ-5";
  return async (method, _path, body) => {
    if (method === "PUT") {
      puts.push(body);
      return null;
    }
    const result = {fields: {parent: {key: parent}}, id: "1001"};
    parent = after;
    return result;
  };
};

test("update_ticket re-parents an existing sub-task through Jira's Change Parent form", async () => {
  const {forms, sent} = moveForm();
  const server = fakeServer();
  registerUpdateTicket(server, reparentJira("PROJ-9"), forms);

  const result = await server.tools.get("update_ticket")({
    parent_key: "PROJ-9",
    ticket_id: "PROJ-1",
  });
  assert.equal(
    result.content[0].text,
    "PROJ-1 updated successfully. Saved in Jira: parent: PROJ-9",
  );
  // One session, Move wizard first: the parent form needs both.
  assert.deepEqual(
    sent.map((s) => [s.session, s.method, s.url.replace(/^.*\/secure\//, "")]),
    [
      [1, "open", "MoveSubTaskChooseOperation!default.jspa?id=1001"],
      [1, "open", "MoveSubTaskParent!default.jspa?id=1001"],
      [1, "submit", "MoveSubTaskParent.jspa"],
    ],
  );
  const {fields} = sent[2];
  assert.equal(fields.get("id"), "1001");
  assert.equal(fields.get("parentIssue"), "PROJ-9");
  assert.equal(fields.get("atl_token"), "TOK1");
});

test("update_ticket reports why Jira rejected a sub-task's new parent", async () => {
  const {forms} = moveForm({errors: "Parent issue PROJ-9 is a sub-task"});
  const server = fakeServer();
  const puts = [];
  registerUpdateTicket(server, reparentJira("PROJ-5", puts), forms);

  const result = await server.tools.get("update_ticket")({
    parent_key: "PROJ-9",
    summary: "New title",
    ticket_id: "PROJ-1",
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /Parent issue PROJ-9 is a sub-task/);
  // The rejection reports nothing changed, so the summary must not be saved.
  assert.deepEqual(puts, []);
});

test("update_ticket appends implementation notes to a description sent in the same call", async () => {
  const server = fakeServer();
  const calls = [];
  registerUpdateTicket(server, async (method, path, body) => {
    calls.push([method, path, body]);
    return null;
  });

  await server.tools.get("update_ticket")({
    description: "New text",
    implementation_notes: "Note",
    ticket_id: "PROJ-1",
  });
  assert.deepEqual(calls, [
    [
      "PUT",
      "/issue/PROJ-1",
      {
        fields: {
          description: "New text\n\n--- Implementation Notes ---\nNote",
        },
      },
    ],
    ["GET", "/issue/PROJ-1?fields=description&expand=names", undefined],
  ]);
});

test("update_ticket does not append the same implementation notes again on a retry", async () => {
  const server = fakeServer();
  let saved = "Base";
  let puts = 0;
  registerUpdateTicket(server, async (method, _path, body) => {
    if (method === "GET") return {fields: {description: saved}};
    saved = body.fields.description.replace(/\r?\n/g, "\r\n");
    if (++puts > 1) return null;
    throw new Error("Jira did not answer within 30s; safe to retry");
  });
  const append = (implementation_notes) =>
    server.tools.get("update_ticket")({
      implementation_notes,
      ticket_id: "PROJ-1",
    });

  assert.equal((await append("Done")).isError, true);
  assert.equal((await append("Done")).isError, undefined);
  await append("More");
  assert.equal(
    saved.replaceAll("\r\n", "\n"),
    "Base\n\n--- Implementation Notes ---\nDone\n\n--- Implementation Notes ---\nMore",
  );
});

test("update_ticket succeeds when Jira applies the requested Epic Link", async () => {
  const server = fakeServer();
  const calls = [];
  const fakeJira = async (method, path) => {
    calls.push(`${method} ${path}`);
    if (method === "PUT") return null;
    return {fields: {customfield_10001: "PROJ-9", labels: ["ui"]}};
  };
  registerUpdateTicket(server, fakeJira);

  const result = await server.tools.get("update_ticket")({
    epic_key: "PROJ-9",
    labels: ["ui"],
    ticket_id: "PROJ-1",
  });
  assert.equal(
    result.content[0].text,
    "PROJ-1 updated successfully. Saved in Jira: Epic Link: PROJ-9; labels: ui",
  );
  assert.deepEqual(calls, [
    "PUT /issue/PROJ-1",
    "GET /issue/PROJ-1?fields=customfield_10001,labels&expand=names",
  ]);
});

test("update_ticket reports Jira's silent rejection of an Epic Link change", async () => {
  const server = fakeServer();
  const fakeJira = async (method) => {
    if (method === "PUT") return null;
    return {fields: {customfield_10001: undefined}};
  };
  registerUpdateTicket(server, fakeJira);

  const result = await server.tools.get("update_ticket")({
    epic_key: "PROJ-9",
    ticket_id: "PROJ-1",
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /still "no epic"/);
  assert.match(result.content[0].text, /Sub-tasks or Epics themselves/);
});

test("update_tickets applies the same fields to each ticket once and reports a failure", async () => {
  const server = fakeServer();
  const puts = [];
  registerUpdateTicket(server, async (method, path, body) => {
    if (method === "PUT") {
      if (path === "/issue/PROJ-2") throw new Error("denied");
      puts.push([path, body.fields.priority]);
    }
    return null;
  });

  const result = await server.tools.get("update_tickets")({
    priority: "High",
    ticket_ids: ["proj-1", "PROJ-2", "PROJ-3", "PROJ-1 "],
  });

  assert.deepEqual(puts, [
    ["/issue/PROJ-1", {name: "High"}],
    ["/issue/PROJ-3", {name: "High"}],
  ]);
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /1 of 3 failed/);
  assert.match(result.content[0].text, /PROJ-2 failed/);
});

test("update_tickets refuses a type change instead of opening a wizard per ticket", async () => {
  const server = fakeServer();
  registerUpdateTicket(server, async () => {
    throw new Error("jiraRequest should not be called");
  });

  const result = await server.tools.get("update_tickets")({
    issue_type: "Bug",
    ticket_ids: ["PROJ-1"],
  });

  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /issue_type not supported/);
});

test("update_ticket sends fix_versions as Jira's fixVersions names", async () => {
  const server = fakeServer();
  const calls = [];
  registerUpdateTicket(server, async (method, path, body) => {
    calls.push([method, path, body]);
    return null;
  });

  await server.tools.get("update_ticket")({
    fix_versions: ["Release_08/12/2026"],
    ticket_id: "PROJ-1",
  });
  assert.deepEqual(calls, [
    [
      "PUT",
      "/issue/PROJ-1",
      {fields: {fixVersions: [{name: "Release_08/12/2026"}]}},
    ],
    ["GET", "/issue/PROJ-1?fields=fixVersions&expand=names", undefined],
  ]);
});

const defectOrigin = {
  customfield_12000: {
    allowedValues: [
      {id: "201", value: "Design"},
      {id: "202", value: "Integration Issue"},
    ],
    name: "Defect Origin",
  },
};

test("update_ticket sets a select custom field by name as its option id", async () => {
  const server = fakeServer();
  const calls = [];
  registerUpdateTicket(server, async (method, path, body) => {
    calls.push([method, path, body]);
    return method === "GET" ? {fields: defectOrigin} : null;
  });

  await server.tools.get("update_ticket")({
    custom_fields: {"defect origin": "integration issue"},
    ticket_id: "PROJ-1",
  });
  assert.deepEqual(calls, [
    ["GET", "/issue/PROJ-1/editmeta", undefined],
    ["PUT", "/issue/PROJ-1", {fields: {customfield_12000: {id: "202"}}}],
    ["GET", "/issue/PROJ-1?fields=customfield_12000&expand=names", undefined],
  ]);
});

test("update_ticket lists the valid options when a custom field value is not one", async () => {
  const server = fakeServer();
  const puts = [];
  registerUpdateTicket(server, async (method, _path, body) => {
    if (method === "PUT") puts.push(body);
    return {fields: defectOrigin};
  });

  const result = await server.tools.get("update_ticket")({
    custom_fields: {"Defect Origin": "Coding"},
    ticket_id: "PROJ-1",
  });
  assert.equal(result.isError, true);
  assert.match(
    result.content[0].text,
    /"Coding" is not a valid Defect Origin\. Valid values: Design, Integration Issue/,
  );
  assert.deepEqual(puts, []);
});

test("update_ticket sends a number custom field as a JSON number", async () => {
  const server = fakeServer();
  const puts = [];
  registerUpdateTicket(server, async (method, _path, body) => {
    if (method === "PUT") puts.push(body);
    return {
      fields: {
        customfield_10002: {name: "Story Points", schema: {type: "number"}},
      },
    };
  });

  await server.tools.get("update_ticket")({
    custom_fields: {"Story Points": "13"},
    ticket_id: "PROJ-1",
  });
  assert.deepEqual(puts, [{fields: {customfield_10002: 13}}]);
});

test("update_ticket sets the Sprint custom field to the ID of the named sprint", async () => {
  const server = fakeServer();
  const puts = [];
  registerUpdateTicket(server, async (method, path, body) => {
    if (method === "PUT") puts.push(body);
    if (path.includes("/board?")) return {values: [{id: 7, type: "scrum"}]};
    if (path.includes("/sprint?")) {
      return {values: [{id: 42, name: "PROJ Sprint 12", state: "future"}]};
    }
    return {
      fields: {
        customfield_10101: {
          name: "Sprint",
          schema: {
            custom: "com.pyxis.greenhopper.jira:gh-sprint",
            type: "array",
          },
        },
      },
    };
  });

  await server.tools.get("update_ticket")({
    custom_fields: {Sprint: "proj sprint 12"},
    ticket_id: "PROJ-1",
  });
  assert.deepEqual(puts, [{fields: {customfield_10101: 42}}]);
});

test("update_ticket keeps the original estimate when it sets the remaining one", async () => {
  for (const [params, originalEstimate] of [
    [{}, "2h"],
    [{original_estimate: "4h"}, "4h"],
  ]) {
    const server = fakeServer();
    const puts = [];
    registerUpdateTicket(server, async (method, _path, body) => {
      if (method === "GET") {
        return {fields: {timetracking: {originalEstimate: "2h"}}};
      }
      puts.push(body);
      return null;
    });

    await server.tools.get("update_ticket")({
      ...params,
      remaining_estimate: "55m",
      ticket_id: "PROJ-1",
    });
    assert.deepEqual(puts, [
      {
        fields: {},
        update: {
          timetracking: [{edit: {originalEstimate, remainingEstimate: "55m"}}],
        },
      },
    ]);
  }
});

const updateWith = async (args, readSaved) => {
  const server = fakeServer();
  registerUpdateTicket(server, async (method, path) => {
    if (path.endsWith("/editmeta"))
      return {fields: {customfield_10001: {name: "Team"}}};
    return method === "GET" ? readSaved() : null;
  });
  return server.tools.get("update_ticket")({ticket_id: "PROJ-1", ...args});
};

test("update_ticket reports the values Jira holds, not the ones sent", async () => {
  const result = await updateWith(
    {
      assignee: "bob",
      description: "Line 1\nLine 2",
      labels: [],
      original_estimate: "60m",
    },
    () => ({
      fields: {
        assignee: {displayName: "Bob Tran", name: "bob"},
        description: "Line 1\r\nLine 2",
        labels: [],
        timetracking: {originalEstimate: "1h", remainingEstimate: "0m"},
      },
      names: {assignee: "Assignee", labels: "Labels"},
    }),
  );
  assert.equal(
    result.content[0].text,
    "PROJ-1 updated successfully. Saved in Jira: Description: text saved as sent; Assignee: Bob Tran; Labels: Not set; Original Estimate: 1h; Remaining Estimate: 0m",
  );
});

test("update_ticket says when Jira holds a different description", async () => {
  const result = await updateWith({description: "New text"}, () => ({
    fields: {description: "Old text"},
  }));
  assert.match(result.content[0].text, /Description: saved text differs/);
});

for (const [args, unconfirmed] of [
  [{summary: "New title"}, ""],
  [
    {description: "New text", epic_key: "PROJ-9"},
    '; Jira may have ignored the new Epic Link, so check it with get_ticket, custom_fields ["customfield_10001"]',
  ],
]) {
  test(`update_ticket still succeeds when ${Object.keys(args)} cannot be read back`, async () => {
    const result = await updateWith(args, () => {
      throw new Error("Jira API 503");
    });
    // An error here would invite a second write of a change that went through.
    assert.equal(result.isError, undefined);
    assert.equal(
      result.content[0].text,
      `PROJ-1 updated successfully. Saved in Jira: the write went through, do not repeat it, but reading it back failed (Jira API 503)${unconfirmed}`,
    );
  });
}

// On a Jira without JIRA_EPIC_LINK_FIELD set, the default ID can belong to another field.
test("update_ticket compares the Epic Link field only for epic_key", async () => {
  const result = await updateWith({custom_fields: {Team: "42"}}, () => ({
    fields: {customfield_10001: {id: "42", name: "Core"}},
    names: {customfield_10001: "Team"},
  }));
  assert.equal(
    result.content[0].text,
    "PROJ-1 updated successfully. Saved in Jira: Team: Core",
  );
});

test("update_ticket counts a cleared Epic Link as applied", async () => {
  const result = await updateWith({epic_key: ""}, () => ({
    fields: {customfield_10001: null},
  }));
  assert.equal(
    result.content[0].text,
    "PROJ-1 updated successfully. Saved in Jira: Epic Link: Not set",
  );
});
