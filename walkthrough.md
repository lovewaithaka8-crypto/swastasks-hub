# Security Summary

**Reviewed Files**: 12
**Issues Resolved**: 9

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Announcement Role Gate | `server/routes/v1.ts` | 4709 | `POST /api/v1/admin/announcements` only checked `requireAdminAuth`, allowing any active staff role to publish announcements even though the rules and UI restrict it. | Medium | Fixed | Added `requireSuperAdmin` middleware to `POST /api/v1/admin/announcements` and restricted `announcements` Firestore writes to Super Admin or `platform_settings` write admins. |
| Read-Only Email Auditor Scope | `server/routes/v1.ts` & `src/App.tsx` | 5789 / 587 | Staff with read-only `email.view` could call `POST /api/v1/admin/email/process-scheduled`, and `email.view` was included in the `email_logs` update rule. | Medium | Fixed | Replaced `email.view` with `email.schedule \| email.send \| email.retry_failed` on the server route and background UI timer, and removed `email.view` from `email_logs` Firestore update rules. |
| Template Mutation Restriction | `firestore.rules` | 1924 | Staff with `email.send` could update any fields on `email_templates` instead of only incrementing usage counters. | Medium | Fixed | Restricted `email.send` updates on `email_templates` strictly to `['usageCount', 'updatedAt']`. |
| Suspended User Write Blocking | `firestore.rules` | 56 | Marketplace rules (`tasks`, `bids`, `assignments`, `work_submissions`, `disputes`, `wallets`, `withdrawals`, `messages`, `support_tickets`, `notifications`, `clients`, `activity_logs`) only checked `isSignedIn()` rather than active user status. | High | Fixed | Added `isActivePublicUser()` and `isActiveClientAccount()` helpers checking `users/{uid}.status == 'active'` and enforced them across marketplace writes. |
| Self-Verification & Role Parity | `firestore.rules` | 1018, 1177 | Unverified tokens could read matching `staff_invitations`, self-registering users could claim `verificationStatus == 'verified'` without `email_verified`, and `accountType`/`role` could diverge. | High | Fixed | Enforced `isEmailVerified()` for `staff_invitations` reads and `'verified'` self-assignment, enforced `accountType == role`, and locked active status on self-updates. |
| Cross-Document Marketplace Checks | `firestore.rules` | 1392, 1453, 1519, 1575, 1720, 2075 | Direct Firestore creates on `bids`, `assignments`, `work_submissions`, `disputes`, `withdrawals`, and `messages` did not verify parent task/assignment state or wallet balance. | High | Fixed | Added parent-document existence, status, participant, and wallet balance checks to each create rule. |
| Staff Login & Notification Scope | `firestore.rules` | 1135, 2050 | Non-Super Admins could create `staff_login_history` for arbitrary UIDs or mark personal notifications (`recipientUid`) belonging to other users as read. | Medium | Fixed | Constrained non-Super Admin `staff_login_history` creates to `uid == request.auth.uid` and restricted notification read toggles to owners, Super Admin, or department-wide notices in the same department. |
| Schema Bounds Hardening | `firestore.rules` | 221 | Several collections permitted unbounded optional string/list/number fields inside validation blueprints. | Low | Fixed | Added explicit type, `.size()`, and range bounds across validation functions while maintaining `1`–`2` read lookup budgets. |
| Transitive gRPC Advisories | `bun.lock` | — | Dependency audit flagged two transitive `@grpc/grpc-js` advisories pulled in by `firebase` / `firebase-admin`. | Low | Needs Follow-Up | Documented the two transitive advisories (`@grpc/grpc-js@1.9.16` and `1.14.7`) for upstream Firebase SDK upgrade tracking; no direct vulnerable secrets or app code affected. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Firebase Authentication & Tokens | `server/middleware/auth.ts` | Verifies Firebase ID tokens server-side (`verifyFirebaseIdToken`), enforces `email_verified`, checks `sessionRevokedAt`, and resolves role/department claims from `admin_users`. |
| Secrets & OAuth Isolation | `server/services/messaging.ts` & `src/components/departments/CentralEmailSettingsPanel.tsx` | Server-only SMTP credentials stay in `process.env`; Gmail OAuth tokens are passed per-request via headers and never stored in `platform_settings/email_configuration`. |
| Firestore Query & Array Guards | `firestore.rules` | Keeps `teamMemberUids` array-contains `list` guards compatible with Firestore static query evaluation and preserves zero-extra-read pure-data helpers. |
| Immutable Audit Trails | `firestore.rules` | `activity_logs`, `staff_verification_audits`, `department_messages`, `staff_login_history`, and `api_logs` enforce `allow update, delete: if false`. |

## PoC Verification

### Unprivileged Staff Publishing Platform Announcements
#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Role Authorization Check |
| Impact | Medium |
| Affected File | `server/routes/v1.ts:4709` |
| Test Scenario | Non-Super Admin staff member sends `POST /api/v1/admin/announcements` with `{ title: "Notice", body: "Test", audience: "all" }`. |

#### How It Was Fixed
Added `requireSuperAdmin` middleware to `POST /api/v1/admin/announcements` and tightened `announcements` Firestore write rules to require Super Admin or `platform_settings` write privileges.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request hits `POST /api/v1/admin/announcements` at `server/routes/v1.ts:4708` | `requireAdminAuth` verifies Firebase token and resolves staff profile |
| 2 | Execution reaches `requireSuperAdmin` at `server/routes/v1.ts:4709` (`server/middleware/auth.ts:325`) | Checks `admin.role !== 'SUPER_ADMIN'` and returns HTTP `403` |
| 3 | Direct Firestore SDK create hits `firestore.rules:2000` | `isSuperAdmin()` / `platform_settings` write check evaluates `false` -> `PERMISSION_DENIED` |

#### Conclusion
**Fix Verified** - Neither the backend announcement endpoint nor direct Firestore writes allow unprivileged staff to publish platform-wide announcements.

### Read-Only Email Auditor Triggering Scheduled Email Processing
#### Summary
| Field | Value |
|---|---|
| Issue Type | Over-Permissive Role Check |
| Impact | Medium |
| Affected File | `server/routes/v1.ts:5789` |
| Test Scenario | Audit Administrator with `actions: ['view', 'email.view']` sends `POST /api/v1/admin/email/process-scheduled` or attempts `UPDATE /email_logs/{id}`. |

#### How It Was Fixed
Removed `email.view` from `POST /api/v1/admin/email/process-scheduled`, stopped triggering the background scheduler from `canViewEmail` in `src/App.tsx`, and removed `email.view` from `email_logs` update rules.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request hits `POST /api/v1/admin/email/process-scheduled` at `server/routes/v1.ts:5787` | `requireAdminAuth` resolves `AUDIT_ADMINISTRATOR` profile |
| 2 | Reaches `requireEmailPermission('email.schedule', 'email.send', 'email.retry_failed')` at `server/routes/v1.ts:5789` | `hasEmailPermission` returns `false` for all three write scopes -> HTTP `403` |
| 3 | Direct Firestore SDK `UPDATE /email_logs/{id}` hits `firestore.rules:1870` | Fails `email.retry_failed` / `email.schedule` / `email.send` check -> `PERMISSION_DENIED` |

#### Conclusion
**Fix Verified** - Read-only auditors retain read visibility into email history while being blocked from triggering or modifying email delivery state.

### Suspended User or Out-of-Bounds Marketplace Writes
#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Account Status & Cross-Document Validation |
| Impact | High |
| Affected File | `firestore.rules:56, 1392, 1720` |
| Test Scenario | Suspended user attempts `CREATE /bids/{bidId}` or active worker submits `CREATE /withdrawals/{id}` exceeding `wallets/{uid}.availableBalanceKes`. |

#### How It Was Fixed
Added `isActivePublicUser()` checking `users/{uid}.status == 'active'`, plus parent-task status validation on bids and wallet balance validation on withdrawals.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Firestore SDK write reaches `match /bids/{bidId}` (`firestore.rules:1386`) or `match /withdrawals/{withdrawalId}` (`firestore.rules:1715`) | Schema validator passes structural types |
| 2 | `isActivePublicUser()` reads `/databases/$(database)/documents/users/$(request.auth.uid)` (`firestore.rules:56`) | Suspended user fails `status == 'active'` -> `PERMISSION_DENIED` |
| 3 | Worker withdrawal exceeds balance at `firestore.rules:1723` | `availableBalanceKes >= incoming().amountKes` evaluates `false` -> `PERMISSION_DENIED` |

#### Conclusion
**Fix Verified** - Suspended accounts and invalid cross-document marketplace or withdrawal payloads are rejected at the database rules layer.
