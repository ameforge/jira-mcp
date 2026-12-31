export const AGILE = "/rest/agile/1.0";

const SPRINT_KEYS =
  "id|rapidViewId|state|name|startDate|endDate|completeDate|activatedDate|sequence|goal|autoStartStop|synced";

// Jira Server returns the Sprint field as Java text: "...Sprint@1f[id=41,state=ACTIVE,name=S12,goal=<null>]".
const parseSprint = (raw) => {
  const body = /^com\.atlassian\.greenhopper\.[^[]*\[(.*)\]$/s.exec(raw)?.[1];
  if (!body) return null;
  // A name or goal may hold a comma, so a value runs up to the next known key.
  const pairs = body.matchAll(
    new RegExp(`(${SPRINT_KEYS})=(.*?)(?=,(?:${SPRINT_KEYS})=|$)`, "gs"),
  );
  const {endDate, id, name, startDate, state} = Object.fromEntries(
    [...pairs].map(([, k, v]) => [k, v]),
  );
  return {endDate, id, name, startDate, state: state?.toLowerCase()};
};

const sprintLabel = ({endDate, id, name, startDate, state}) => {
  const day = (d) => (/^\d/.test(d) ? d.slice(0, 10) : "?");
  const dates = /^\d/.test(startDate) && `${day(startDate)} to ${day(endDate)}`;
  return `${name} (${[id, state, dates].filter(Boolean).join(", ")})`;
};

export const showSprint = (raw) => {
  const sprint = parseSprint(raw);
  return sprint && sprintLabel(sprint);
};

// A carried-over ticket keeps its closed sprints in the field; the open one is where it is now.
export const currentSprint = (value) => {
  const sprints = [value].flat().map(parseSprint).filter(Boolean);
  if (!sprints.length) return value;
  const inState = (state) => sprints.find((s) => s.state === state);
  const latest = () =>
    sprints.reduce((a, b) => (b.endDate > a.endDate ? b : a));
  return sprintLabel(inState("active") ?? inState("future") ?? latest());
};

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
export const openSprints = async (jira, project, state = "active,future") => {
  const boards = await allPages(
    jira,
    `${AGILE}/board?projectKeyOrId=${encodeURIComponent(project)}`,
  );
  const sprints = new Map();
  for (const board of boards.filter((b) => b.type === "scrum")) {
    const values = await allPages(
      jira,
      `${AGILE}/board/${board.id}/sprint?state=${state}`,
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
