import assert from "node:assert/strict";
import {test} from "node:test";
import {registerAddComment} from "../../src/tools/comment/add.js";
import {registerUpdateComment} from "../../src/tools/comment/update.js";
import {fakeServer} from "../helpers/fake-server.js";

for (const [register, name] of [
  [registerAddComment, "add_comment"],
  [registerUpdateComment, "update_comment"],
]) {
  test(`${name} says whether Jira saved the text as sent`, async () => {
    for (const [saved, expected] of [
      ["Line 1\r\nLine 2", /\(text saved as sent\)$/],
      ["Line 1", /\(saved text differs from the text sent\)$/],
      [undefined, /\(saved text not returned\)$/],
    ]) {
      const server = fakeServer();
      register(server, async () => ({body: saved, id: "10001"}));
      const result = await server.tools.get(name)({
        body: "Line 1\nLine 2",
        comment_id: "10001",
        ticket_id: "PROJ-1",
      });
      assert.match(result.content[0].text, expected);
    }
  });
}
