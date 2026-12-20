import fs from 'node:fs';
import path from 'node:path';

const token = (process.env.VERCEL_TOKEN || '').trim();
const orgId = (process.env.VERCEL_ORG_ID || '').trim();
const projectId = (process.env.VERCEL_PROJECT_ID || '').trim();

function sanitizeMessage(raw) {
  let msg = String(raw || '').replace(/[\r\n]+/g, ' ').trim();
  if (token) {
    msg = msg.split(token).join('[REDACTED]');
  }
  msg = msg.replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]');
  return msg.slice(0, 180);
}

function fail(message) {
  console.error(`::error::${sanitizeMessage(message)}`);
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

// Do not call /v5/user/tokens/current here: it is a user-level token-metadata
// endpoint and rejects Team-scoped tokens. Validate the credential against the
// existing team/project resources below instead.
console.log('Checking Vercel access using the configured team and existing project.');

const isTeamOrgId = orgId.startsWith('team_');

// 1b. Separately verify access to the configured team when using a team org ID
let verifiedTeamSlug = '';
if (isTeamOrgId) {
  const teamRes = await fetchJson(`https://api.vercel.com/v2/teams/${encodeURIComponent(orgId)}`);
  if (teamRes.status === 401 || teamRes.status === 403 || teamRes.status === 404) {
    const errDetail = sanitizeMessage(
      teamRes.body?.error?.message || teamRes.body?.error?.code || 'Unable to access configured team.'
    );
    fail(
      `Authenticated VERCEL_TOKEN cannot access team "${orgId}" (HTTP ${teamRes.status}): ${errDetail}. Check token team scope and VERCEL_ORG_ID.`
    );
  }
  if (!teamRes.ok) {
    fail(`Failed to verify access to team "${orgId}" (HTTP ${teamRes.status}).`);
  }
  verifiedTeamSlug = teamRes.body?.slug ? String(teamRes.body.slug) : orgId;
  console.log(`Verified access to Vercel team "${verifiedTeamSlug}" (${orgId}).`);
}

// 2. Look up the existing project under the configured org/team scope (never creates a new project)
let projectRes;
if (isTeamOrgId) {
  // Team-scoped tokens already identify their team; Vercel recommends omitting
  // teamId for scoped tokens. Retry with teamId for Full Account tokens.
  projectRes = await fetchJson(
    `https://api.vercel.com/v9/projects/${encodeURIComponent(projectId)}`
  );
  if (!projectRes.ok && (projectRes.status === 401 || projectRes.status === 403 || projectRes.status === 404)) {
    const scopedRetry = await fetchJson(
      `https://api.vercel.com/v9/projects/${encodeURIComponent(projectId)}?teamId=${encodeURIComponent(orgId)}`
    );
    if (scopedRetry.ok) projectRes = scopedRetry;
  }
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
        `Project was found under your personal Vercel account, not team ${orgId}. Update VERCEL_ORG_ID accordingly.`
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
  vercelScope = verifiedTeamSlug || resolvedAccountId;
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
