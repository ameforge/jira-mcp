export const AGILE = "/rest/agile/1.0";

const allPages = async (jira, path) => {
  const values = [];
  for (let url = path; url; ) {
    const page = await jira("GET", url);
    const got = page?.values ?? [];
    values.push(...got);
    url =
      page?.isLast === false && got.length
        ? `${path}&startAt=${values.length}`
        : null;
  }
  return values;
};

// Kanban boards have no sprints and reject the sprint listing, so only scrum boards are read.
export const openSprints = async (jira, project) => {
  const boards = await allPages(
    jira,
    `${AGILE}/board?projectKeyOrId=${encodeURIComponent(project)}`,
  );
  const sprints = new Map();
  for (const board of boards.filter((b) => b.type === "scrum")) {
    const values = await allPages(
      jira,
      `${AGILE}/board/${board.id}/sprint?state=active,future`,
    );
    for (const s of values) sprints.set(s.id, s);
  }
  return [...sprints.values()];
};

export const sprintId = async (jira, project, sprint) => {
  const wanted = String(sprint).trim();
  if (/^\d+$/.test(wanted)) return {id: Number(wanted), name: wanted};
  const sprints = await openSprints(jira, project);
  const matches = sprints.filter(
    (s) => s.name.toLowerCase() === wanted.toLowerCase(),
  );
  if (matches.length !== 1) {
    const list = sprints.map((s) => `${s.name} (${s.id}, ${s.state})`);
    throw new Error(
      (matches.length
        ? `${matches.length} sprints named "${sprint}"; pass the sprint ID. `
        : `No active or future sprint named "${sprint}" in ${project}. `) +
        (list.length
          ? `Open sprints: ${list.join("; ")}`
          : "No open sprints found"),
    );
  }
  return matches[0];
};
