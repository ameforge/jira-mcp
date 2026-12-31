// Jira rejects an unknown issue type without naming the valid ones, so the caller would keep guessing.
const withValidNames = async (call, pattern, label, names) => {
  try {
    return await call();
  } catch (err) {
    if (!pattern.test(err.message)) throw err;
    const list = await names(err).catch(() => null);
    if (!list?.length) throw err;
    throw new Error(
      `${err.message}\nValid ${label}: ${[...new Set(list)].join(", ")}`,
    );
  }
};

export const linkTypes = async (jira) =>
  (await jira("GET", "/issueLinkType")).issueLinkTypes;

export const withIssueTypes = (call, jira, project) =>
  // JQL: "... for the field 'issuetype'" (or 'type'); create/update: {"issuetype":"..."}.
  withValidNames(
    call,
    /field '(issuetype|type)'|"issuetype"/,
    "issue types",
    async () =>
      project
        ? (await jira("GET", `/project/${project}`)).issueTypes.map(
            (t) => t.name,
          )
        : (await jira("GET", "/issuetype")).map((t) => t.name),
  );

const UNKNOWN_USER =
  /The value '([^']+)' does not exist for the field 'assignee'/;

// Any other field, e.g. a custom select: the fields above have their own lookup.
const UNKNOWN_OPTION =
  /(?:The option '[^']+' for field|does not exist for the field) '(?!(?:issuetype|type|priority|assignee)')([^']+)'/;

const withJqlNames = (call, jira) =>
  withValidNames(
    () =>
      withValidNames(
        () =>
          withValidNames(
            () =>
              withValidNames(
                () => withIssueTypes(call, jira),
                /Issue link type '.+' could not be found/,
                "link names (as linkedIssues takes them)",
                async () =>
                  (await linkTypes(jira))
                    .flatMap((t) => [t.inward, t.outward])
                    .map((n) => `"${n}"`),
              ),
            /field 'priority'/,
            "priorities",
            async () => (await jira("GET", "/priority")).map((p) => p.name),
          ),
        UNKNOWN_USER,
        "users (JQL takes the username)",
        async (err) => {
          const params = new URLSearchParams({
            maxResults: "10",
            username: err.message.match(UNKNOWN_USER)[1],
          });
          return (await jira("GET", `/user/search?${params}`)).map(
            (u) => `${u.name} (${u.displayName})`,
          );
        },
      ),
    UNKNOWN_OPTION,
    "values (Jira suggests at most 15, quoted as JQL takes them)",
    async (err) => {
      const params = new URLSearchParams({
        fieldName: err.message.match(UNKNOWN_OPTION)[1],
        fieldValue: "",
      });
      return (
        await jira("GET", `/jql/autocompletedata/suggestions?${params}`)
      ).results.map((r) => r.value);
    },
  );

/**
 * @param {Function} jira
 * @param {{fields: string, jql: string, maxResults: number}} query
 */
export const searchIssues = (jira, {fields, jql, maxResults}) => {
  const params = new URLSearchParams({
    fields,
    jql,
    maxResults: String(maxResults),
  });
  return withJqlNames(() => jira("GET", `/search?${params}`), jira);
};

// Jira names the screen, not the fix, so callers kept retrying the same estimate.
export const estimateHint = (message) =>
  /"timetracking":"Field 'timetracking' cannot be set/.test(message)
    ? "This project's edit screen has no Time Tracking field, so estimates cannot be set on its tickets; leave them out."
    : null;
