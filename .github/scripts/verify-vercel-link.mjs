import fs from 'node:fs';
import path from 'node:path';

const token = (process.env.VERCEL_TOKEN || '').trim();
const orgId = (process.env.VERCEL_ORG_ID || '').trim();
const projectId = (process.env.VERCEL_PROJECT_ID || '').trim();

function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

if (!token || !orgId || !projectId) {
  fail('Missing VERCEL_TOKEN, VERCEL_ORG_ID, or VERCEL_PROJECT_ID environment variable.');
}

const headers = {
  Authorization: `Bearer ${token}`,
  Accept: 'application/json',
};

async function fetchJson(url) {
  const res = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(15_000),
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { ok: res.ok, status: res.status, body };
}

// 1. Validate VERCEL_TOKEN without logging any token or personal secret
const userRes = await fetchJson('https://api.vercel.com/v2/user');
if (userRes.status === 401 || userRes.status === 403) {
  fail(
    `VERCEL_TOKEN authentication failed (HTTP ${userRes.status}). Verify the token is valid, not expired, and has deployment access.`
  );
}
if (!userRes.ok || !userRes.body?.user?.id) {
  fail(`Unable to verify Vercel account for VERCEL_TOKEN (HTTP ${userRes.status}).`);
}

const userId = String(userRes.body.user.id);
const isTeamOrgId = orgId.startsWith('team_');

// 2. Look up the existing project under the configured org/team scope (never creates a new project)
let projectRes;
if (isTeamOrgId) {
  projectRes = await fetchJson(
    `https://api.vercel.com/v9/projects/${encodeURIComponent(projectId)}?teamId=${encodeURIComponent(orgId)}`
  );
} else {
  projectRes = await fetchJson(
    `https://api.vercel.com/v9/projects/${encodeURIComponent(projectId)}`
  );
}

if (projectRes.status === 401 || projectRes.status === 403) {
  // Check whether the project is accessible under a different scope for actionable diagnostics
  if (isTeamOrgId) {
    const personalCheck = await fetchJson(
      `https://api.vercel.com/v9/projects/${encodeURIComponent(projectId)}`
    );
    if (personalCheck.ok) {
      fail(
        `VERCEL_ORG_ID (${orgId}) is a team ID, but project was found under your personal Vercel account instead. Update VERCEL_ORG_ID to match the project owner or move the token scope.`
      );
    }
  }
  fail(
    `VERCEL_TOKEN lacks permission to read Vercel Project Settings (HTTP ${projectRes.status}). Check token scope/team access and confirm VERCEL_ORG_ID and VERCEL_PROJECT_ID belong to the same team/account.`
  );
}

if (projectRes.status === 404) {
  // Diagnose common mismatch: personal user ID used for a team project, or wrong project ID
  if (!isTeamOrgId) {
    const teamsRes = await fetchJson('https://api.vercel.com/v2/teams');
    const teams = Array.isArray(teamsRes.body?.teams) ? teamsRes.body.teams : [];
    for (const team of teams) {
      const check = await fetchJson(
        `https://api.vercel.com/v9/projects/${encodeURIComponent(projectId)}?teamId=${encodeURIComponent(team.id)}`
      );
      if (check.ok) {
        fail(
          `Project was found in team "${team.name}" (${team.id}), not personal scope (${orgId}). Update the VERCEL_ORG_ID GitHub secret to that team ID.`
        );
      }
    }
  } else {
    const personalCheck = await fetchJson(
      `https://api.vercel.com/v9/projects/${encodeURIComponent(projectId)}`
    );
    if (personalCheck.ok) {
      fail(
        `Project was found under your personal Vercel account (${userId}), not team ${orgId}. Update VERCEL_ORG_ID accordingly.`
      );
    }
  }
  fail(
    `Vercel project "${projectId}" was not found under org "${orgId}" (HTTP 404). Verify VERCEL_PROJECT_ID (use the project ID starting with "prj_"), VERCEL_ORG_ID, and that VERCEL_TOKEN has access to this project.`
  );
}

if (!projectRes.ok || !projectRes.body?.id) {
  fail(`Failed to retrieve existing Vercel Project Settings (HTTP ${projectRes.status}).`);
}

const resolvedProjectId = String(projectRes.body.id);
const resolvedAccountId = String(projectRes.body.accountId || orgId);
const resolvedName = String(projectRes.body.name || 'unknown');

if (resolvedAccountId !== orgId) {
  fail(
    `VERCEL_ORG_ID mismatch: project "${resolvedName}" belongs to account/team "${resolvedAccountId}", not "${orgId}". Update VERCEL_ORG_ID before deploying so no duplicate project is created.`
  );
}

if (projectId !== resolvedProjectId) {
  console.log(
    `::warning::VERCEL_PROJECT_ID appears to be a project slug/name; linking using canonical project ID "${resolvedProjectId}".`
  );
}

// 3. Remove any stale .vercel linkage and write a verified link to the existing project
const vercelDir = path.resolve(process.cwd(), '.vercel');
fs.rmSync(vercelDir, { recursive: true, force: true });
fs.mkdirSync(vercelDir, { recursive: true });
fs.writeFileSync(
  path.join(vercelDir, 'project.json'),
  `${JSON.stringify({ projectId: resolvedProjectId, orgId: resolvedAccountId })}\n`,
  'utf8'
);

let vercelScope = '';
if (isTeamOrgId) {
  const teamsRes = await fetchJson('https://api.vercel.com/v2/teams');
  const teams = Array.isArray(teamsRes.body?.teams) ? teamsRes.body.teams : [];
  const matched = teams.find((t) => String(t?.id || '') === resolvedAccountId);
  vercelScope = matched?.slug ? String(matched.slug) : resolvedAccountId;
}

if (process.env.GITHUB_OUTPUT) {
  const lines = [
    `vercel_project_id=${resolvedProjectId}`,
    `vercel_org_id=${resolvedAccountId}`,
    `vercel_scope=${vercelScope}`,
    `vercel_project_name=${resolvedName}`,
  ];
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`, 'utf8');
}

console.log(
  `Verified and linked existing Vercel project "${resolvedName}" (${resolvedProjectId}) under ${isTeamOrgId ? `team scope "${vercelScope}"` : 'personal scope'} (${resolvedAccountId}).`
);
