import assert from "node:assert/strict";
import {test} from "node:test";
import {registerGetTicket} from "../../src/tools/ticket/get.js";
import {fakeServer} from "../helpers/fake-server.js";

const FIELDS =
  "summary,status,issuetype,parent,assignee,reporter,priority,duedate,timetracking," +
  "labels,description,subtasks,attachment,customfield_11300," +
  "components,fixVersions,created,updated,resolutiondate,customfield_10006,customfield_10000," +
  "aggregatetimeoriginalestimate,aggregatetimeestimate,aggregatetimespent";

test("get_ticket formats issue fields without hitting live Jira", async () => {
  const server = fakeServer();
  const fakeJira = async (method, path) => {
    assert.equal(method, "GET");
    assert.equal(path, `/issue/PROJ-1?fields=${FIELDS}`);
    return {
      fields: {
        assignee: {displayName: "Alice"},
        customfield_11300: "2026-01-01",
        description: "desc",
        duedate: "2026-02-01",
        issuetype: {name: "Sub-task"},
        labels: ["a", "b"],
        parent: {key: "PROJ-0"},
        priority: {name: "High"},
        reporter: {displayName: "Bob"},
        status: {name: "In Progress"},
        subtasks: [],
        summary: "Do the thing",
        timetracking: {originalEstimate: "2h"},
      },
      key: "PROJ-1",
    };
  };
  registerGetTicket(server, fakeJira);

  const result = await server.tools.get("get_ticket")({ticket_id: "PROJ-1"});
  const text = result.content[0].text;
  assert.match(text, /Key: PROJ-1/);
  assert.match(text, /Assignee: Alice/);
  assert.match(text, /^Type: Sub-task$/m);
  assert.match(text, /^Parent: PROJ-0$/m);
  assert.match(text, /Start Date: 2026-01-01/);
  // Unset fields and comments cost the caller tokens, so they stay out.
  assert.doesNotMatch(text, /Subtasks/);
  assert.doesNotMatch(text, /Comments/);
});

test("get_ticket omits unset fields but keeps the ones that are set", async () => {
  const server = fakeServer();
  const fakeJira = async () => ({
    fields: {status: {name: "Open"}, summary: "Bare ticket"},
    key: "PROJ-2",
  });
  registerGetTicket(server, fakeJira);

  const text = (await server.tools.get("get_ticket")({ticket_id: "PROJ-2"}))
    .content[0].text;
  assert.equal(
    text,
    "Key: PROJ-2\nSummary: Bare ticket\nStatus: Open\nAssignee: Unassigned",
  );
});

test("get_ticket returns comments on request and flags truncation", async () => {
  const server = fakeServer();
  const paths = [];
  const fakeJira = async (_method, path) => {
    paths.push(path);
    return issue;
  };
  const issue = {
    fields: {
      comment: {
        comments: [
          {
            author: {displayName: "Alice"},
            body: "the answer is 42",
            created: "2026-07-01T10:00:00.000+0700",
            id: "10001",
          },
        ],
        total: 3,
      },
      status: {name: "Open"},
      summary: "Has comments",
    },
    key: "PROJ-3",
  };
  registerGetTicket(server, fakeJira);
  const call = server.tools.get("get_ticket");

  assert.doesNotMatch(
    (await call({ticket_id: "PROJ-3"})).content[0].text,
    /the answer is 42/,
  );
  const text = (await call({include_comments: true, ticket_id: "PROJ-3"}))
    .content[0].text;
  assert.equal(paths[1], `/issue/PROJ-3?fields=${FIELDS},comment`);
  assert.match(text, /Comments \(1 most recent of 3\):/);
  // The ID is what update_comment and delete_comment take.
  assert.match(text, /#10001 \[2026-07-01\] Alice: the answer is 42/);
});

test("get_ticket caps a long comment thread and says it capped it", async () => {
  const server = fakeServer();
  const comments = Array.from({length: 45}, (_, n) => ({
    author: {displayName: "Alice"},
    body: `comment ${n + 1}`,
    created: "2026-07-01T10:00:00.000+0700",
  }));
  registerGetTicket(server, async () => ({
    fields: {comment: {comments, total: 45}, status: {}, summary: "Busy"},
    key: "PROJ-4",
  }));

  const text = (
    await server.tools.get("get_ticket")({
      include_comments: true,
      ticket_id: "PROJ-4",
    })
  ).content[0].text;

  assert.match(text, /Comments \(20 most recent of 45\):/);
  assert.match(text, /comment 45/);
  assert.match(text, /comment 26/);
  assert.doesNotMatch(text, /comment 25\b/);
});

test("get_ticket returns image attachments as image blocks on request", async () => {
  const server = fakeServer();
  const attachment = [
    {
      author: {displayName: "Dev A"},
      content: "u1",
      created: "2026-12-10T09:30:00.000+0700",
      filename: "shot.png",
      id: "1",
      mimeType: "image/png",
      size: 10,
    },
    {
      content: "u2",
      filename: "spec.pdf",
      id: "2",
      mimeType: "application/pdf",
      size: 10,
    },
    {content: "u3", filename: "huge.png", mimeType: "image/png", size: 9e6},
    {content: "u4", filename: "gone.jpg", mimeType: "image/jpeg", size: 10},
  ];
  const downloads = [];
  const download = async (url) => {
    downloads.push(url);
    if (url === "u4") throw new Error("Jira attachment 404");
    return "BASE64";
  };
  registerGetTicket(
    server,
    async () => ({
      fields: {attachment, status: {}, summary: "Has shots"},
      key: "PROJ-5",
    }),
    download,
  );
  const call = server.tools.get("get_ticket");

  const plain = await call({ticket_id: "PROJ-5"});
  assert.equal(plain.content.length, 1);
  assert.match(
    plain.content[0].text,
    /Attachments: shot.png \(#1, Dev A, 2026-12-10\), spec.pdf \(#2\)/,
  );
  assert.equal(downloads.length, 0);

  const {content} = await call({include_images: true, ticket_id: "PROJ-5"});
  assert.deepEqual(downloads, ["u1", "u4"]);
  assert.deepEqual(content.slice(1), [
    {data: "BASE64", mimeType: "image/png", type: "image"},
  ]);
  assert.match(content[0].text, /\[image 1\] shot.png/);
  assert.match(
    content[0].text,
    /gone.jpg: download failed \(Jira attachment 404\)/,
  );
  // Skipped for size, not count: raising image_limit would not help.
  assert.match(content[0].text, /huge.png: not shown, too large \(9.0 MB\)/);
  assert.doesNotMatch(content[0].text, /more image/);
});

test("get_ticket keeps returned images within a base64 byte budget", async () => {
  const server = fakeServer();
  // 3.5 MB raw ≈ 4.67 MB base64: each fits alone, but only two fit the budget.
  const attachment = ["a", "b", "c"].map((n) => ({
    content: n,
    filename: `${n}.png`,
    mimeType: "image/png",
    size: 3_500_000,
  }));
  const downloads = [];
  registerGetTicket(
    server,
    async () => ({
      fields: {attachment, status: {}, summary: "Big"},
      key: "PROJ-6",
    }),
    async (url) => {
      downloads.push(url);
      return "B64";
    },
  );

  const {content} = await server.tools.get("get_ticket")({
    include_images: true,
    ticket_id: "PROJ-6",
  });
  assert.deepEqual(downloads, ["a", "b"]);
  assert.equal(content.length, 3);
  assert.match(content[0].text, /c.png: not shown, total size cap reached/);
});

test("get_ticket returns up to image_limit images, default 5", async () => {
  const server = fakeServer();
  const attachment = [1, 2, 3, 4, 5, 6, 7].map((n) => ({
    content: `u${n}`,
    filename: `${n}.png`,
    mimeType: "image/png",
    size: 10,
  }));
  registerGetTicket(
    server,
    async () => ({
      fields: {attachment, status: {}, summary: "Many"},
      key: "PROJ-7",
    }),
    async () => "B64",
  );
  const call = server.tools.get("get_ticket");

  const byDefault = await call({include_images: true, ticket_id: "PROJ-7"});
  assert.equal(byDefault.content.length, 6);
  assert.match(
    byDefault.content[0].text,
    /2 more image\(s\) not shown \(max 5/,
  );

  const raised = await call({
    image_limit: 7,
    include_images: true,
    ticket_id: "PROJ-7",
  });
  assert.equal(raised.content.length, 8);
  assert.doesNotMatch(raised.content[0].text, /not shown/);
});

test("get_ticket lists worklogs with their IDs from the worklog endpoint", async () => {
  const server = fakeServer();
  const paths = [];
  const fakeJira = async (_method, path) => {
    paths.push(path);
    if (path === "/issue/PROJ-4/worklog") {
      return {
        total: 3,
        worklogs: [
          {
            author: {displayName: "Alice"},
            comment: "pairing",
            id: "20001",
            started: "2026-07-02T09:00:00.000+0700",
            timeSpent: "2h",
          },
        ],
      };
    }
    if (path === "/rest/com.deniz.jira.worklog/1.0/worklog/20001") {
      return {
        workLogAttributes: [
          {attrTypeId: 2, attrValue: "9"},
          {attrTypeId: 1, attrValue: "3"},
        ],
      };
    }
    return {fields: {status: {name: "Open"}, summary: "Logged"}, key: "PROJ-4"};
  };
  registerGetTicket(server, fakeJira);

  const text = (
    await server.tools.get("get_ticket")({
      include_worklogs: true,
      ticket_id: "PROJ-4",
    })
  ).content[0].text;
  assert.deepEqual(paths, [
    `/issue/PROJ-4?fields=${FIELDS}`,
    "/issue/PROJ-4/worklog",
    "/rest/com.deniz.jira.worklog/1.0/worklog/20001",
  ]);
  assert.match(text, /Worklogs \(1 most recent of 3\):/);
  // update_worklog and delete_worklog take the ID; the types are the aliases log_work takes.
  assert.match(
    text,
    /#20001 \[2026-07-02\] Alice 2h \[code\/review\]: pairing/,
  );
});

test("get_ticket reads several comma-separated keys and names the one that failed", async () => {
  const server = fakeServer();
  const paths = [];
  registerGetTicket(server, async (_method, path) => {
    paths.push(path);
    const key = path.match(/^\/issue\/([^?]+)/)[1];
    if (key === "PROJ-2") throw new Error("Jira API 404: Issue Does Not Exist");
    return {fields: {status: {name: "Open"}, summary: `S-${key}`}, key};
  });

  const result = await server.tools.get("get_ticket")({
    ticket_id: "PROJ-1, PROJ-2,PROJ-3 proj-1",
  });
  const text = result.content[0].text;
  assert.deepEqual(paths, [
    `/issue/PROJ-1?fields=${FIELDS}`,
    `/issue/PROJ-2?fields=${FIELDS}`,
    `/issue/PROJ-3?fields=${FIELDS}`,
  ]);
  // A partial read must not pass for a full one.
  assert.equal(result.isError, true);
  assert.match(text, /Key: PROJ-1\nSummary: S-PROJ-1/);
  assert.match(text, /PROJ-2 failed: Jira API 404/);
  assert.match(text, /Key: PROJ-3\nSummary: S-PROJ-3/);
});

test("get_ticket refuses images for several keys before reading any", async () => {
  const server = fakeServer();
  const paths = [];
  registerGetTicket(server, async (_method, path) => {
    paths.push(path);
  });
  const result = await server.tools.get("get_ticket")({
    include_images: true,
    ticket_id: "PROJ-1,PROJ-2",
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /one ticket at a time/);
  assert.deepEqual(paths, []);
});

test("get_ticket shows the custom fields asked for by name", async () => {
  const server = fakeServer();
  const paths = [];
  registerGetTicket(server, async (_method, path) => {
    paths.push(path);
    if (path === "/field") {
      return [
        {id: "customfield_12000", name: "Defect Origin"},
        {id: "customfield_12001", name: "Root Cause"},
      ];
    }
    return {
      fields: {
        customfield_12000: {id: "202", value: "Integration Issue"},
        status: {name: "Closed"},
        summary: "Bug",
      },
      key: "PROJ-5",
    };
  });

  const text = (
    await server.tools.get("get_ticket")({
      custom_fields: ["defect origin", "Root Cause"],
      ticket_id: "PROJ-5",
    })
  ).content[0].text;
  assert.equal(
    paths[1],
    `/issue/PROJ-5?fields=${FIELDS},customfield_12000,customfield_12001`,
  );
  assert.match(text, /^Defect Origin: Integration Issue$/m);
  assert.match(text, /^Root Cause: Not set$/m);
});

test("get_ticket takes the other names agents use for ticket_id", async () => {
  const paths = [];
  let call;
  // The schema drops a name it does not declare, so each call goes through it first.
  const server = {
    registerTool: (_name, {inputSchema}, handler) => {
      call = (args) => handler(inputSchema.parse(args));
    },
  };
  registerGetTicket(server, async (_method, path) => {
    paths.push(path);
    return {
      fields: {status: {name: "Open"}, summary: "Bare ticket"},
      key: "PROJ-8",
    };
  });

  for (const name of ["ticket_key", "key", "issue_key", "ticketId"]) {
    const text = (await call({[name]: "PROJ-8"})).content[0].text;
    assert.match(text, /Key: PROJ-8/, name);
    assert.match(paths.pop(), /^\/issue\/PROJ-8\?/, name);
  }
  const missing = await call({});
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /ticket_id is required/);
});

test("get_ticket shows points, sprint, time and dates, and keeps a zero", async () => {
  const server = fakeServer();
  registerGetTicket(server, async () => ({
    fields: {
      aggregatetimeestimate: 0,
      aggregatetimeoriginalestimate: 5400,
      aggregatetimespent: null,
      components: [{name: "API"}, {name: "Web"}],
      created: "2026-11-01T04:06:50.000+0000",
      customfield_10000: [
        "com.atlassian.greenhopper.service.sprint.Sprint@1f[id=41,rapidViewId=2,state=CLOSED,name=Sprint 12, part 2,startDate=2026-11-02T05:00:00.000Z,endDate=2026-11-13T12:00:00.000Z,completeDate=<null>,sequence=41,goal=ship, then rest]",
        "com.atlassian.greenhopper.service.sprint.Sprint@2f[id=42,rapidViewId=2,state=FUTURE,name=Sprint 13,startDate=<null>,endDate=<null>,completeDate=<null>,sequence=42,goal=<null>]",
      ],
      customfield_10006: 0,
      fixVersions: [{name: "1.2"}],
      resolutiondate: null,
      status: {name: "Open"},
      subtasks: [{fields: {summary: "Child"}, key: "PROJ-10"}],
      summary: "Parent ticket",
      timetracking: {
        originalEstimate: "1h",
        remainingEstimate: "0m",
        timeSpent: "2h",
      },
      updated: "2026-11-03T04:06:50.000+0000",
    },
    key: "PROJ-9",
  }));
  const text = (await server.tools.get("get_ticket")({ticket_id: "PROJ-9"}))
    .content[0].text;
  assert.equal(
    text,
    [
      "Key: PROJ-9",
      "Summary: Parent ticket",
      "Status: Open",
      "Assignee: Unassigned",
      "Story Points: 0",
      "Sprint: Sprint 12, part 2 (41, closed, 2026-11-02 to 2026-11-13), Sprint 13 (42, future)",
      "Original Estimate: 1h",
      "Remaining Estimate: 0m",
      "Time Spent: 2h",
      "Total with subtasks: estimated 1.5h, remaining 0h, spent not set",
      "Components: API, Web",
      "Fix Versions: 1.2",
      "Created: 2026-11-01",
      "Updated: 2026-11-03",
      "Subtasks:\n  - PROJ-10: Child",
    ].join("\n"),
  );
});
