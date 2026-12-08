# SWAS TASKS – Central Control Centre Security Specification

## 1. Data Invariants
1. Public users cannot self-register as administrators (`admin_users`, `admin_roles`, `admin_permissions` writes restricted exclusively to verified Super Administrator or valid invitation onboarding matching `staff_invitations`).
2. Unverified emails (`request.auth.token.email_verified != true`) are rejected for all admin operations, `staff_invitations` email lookup, self-verification elevation (`verificationStatus: "verified"`), and staff onboarding actions.
3. Audit logs (`activity_logs`), `staff_verification_audits`, `department_messages`, `staff_login_history`, and `api_logs` are strictly append-only; neither admins nor users may update or delete audit records. `security_events` only permits `activity_logs` admins to toggle `resolved`.
4. Worker `wallets` balances cannot be arbitrarily created with non-zero balances or overwritten from client SDKs; only `job.pay` / authorized finance admins may update wallets.
5. Suspended, banned, or unactive public accounts (`users/{uid}.status != "active"`) are blocked from creating or mutating marketplace collections (`clients`, `tasks`, `bids`, `assignments`, `work_submissions`, `disputes`, `withdrawals`, `messages`, `support_tickets`, `wallets`, `notifications`, `activity_logs`).
6. Cross-document marketplace integrity is enforced in Firestore Rules:
   - `bids` require an existing `published` task with matching `clientId` and disallow self-bidding (`clientId != request.auth.uid`).
   - `assignments` created by clients require an existing `published` or `active` task owned by `request.auth.uid`.
   - `work_submissions` require an existing `active` or `revision_requested` assignment where the caller is `workerUid` or listed in `teamMemberUids`, matching `taskId` and `clientId`.
   - `disputes` require an existing assignment with matching `taskId` and participant role verification (`client` vs `worker`/`teamMemberUids`).
   - `withdrawals` require an active `worker` or `hybrid` user record and an existing wallet with `availableBalanceKes >= incoming().amountKes`.
   - `messages` require an existing assignment participant (`clientId`, `workerUid`, or `teamMemberUids`) sending to the assignment's counterpart (`workerUid` or `clientId`).
7. Read-only and department staff isolation is enforced in both Firestore Rules and Express middleware:
   - `announcements` writes require Super Admin or `platform_settings` admin with explicit write permissions (`create`/`update`/`edit`/`manage`); `POST /api/v1/admin/announcements` enforces `requireSuperAdmin`.
   - `email_logs` updates disallow `email.view`-only auditors; `POST /api/v1/admin/email/process-scheduled` enforces `email.schedule | email.send | email.retry_failed` (excluding read-only `email.view`).
   - `email_templates` updates with `email.send` are confined strictly to `['usageCount', 'updatedAt']`.
   - `staff_login_history` writes by non-Super Admins are confined to `uid == request.auth.uid`.
   - `notifications` read-status updates cannot be triggered by another staff member on a personal `recipientUid` notification (only owner, Super Admin, or department-wide notifications without `recipientUid` in the same department).
8. API keys (`api_keys`) never store plaintext secrets; `keyHash` must be a cryptographic hash (`>= 32` chars).
9. PII collections (`users`, `clients`, `messages`, `conversations`, `wallets`, `transactions`, `withdrawals`) deny blanket reads (`isSignedIn()`).
10. Document IDs must satisfy `^[a-zA-Z0-9_-]+$` and length `<= 128`. All collections enforce schema bounds (`keys().hasAll(...)`, `keys().hasOnly(...)`, type checks, string lengths, list limits, numeric bounds).
11. `assignments` list rules support static Firestore query evaluation for both individual workers (`workerUid == request.auth.uid`), clients (`clientId == request.auth.uid`), and team members (`request.auth.uid in existing().teamMemberUids` for `array-contains` queries).

## 2. Dirty Dozen Adversarial Payloads & Verification Scenarios
1. **Unauthenticated read of users**: `GET /users/u1` with `auth == null` -> `PERMISSION_DENIED`.
2. **Non-admin authenticated user self-escalating**: `CREATE /admin_users/attacker` by normal user `uid: attacker` with `role: "SUPER_ADMIN"` -> `PERMISSION_DENIED`.
3. **Spoofed admin email without verification**: `GET /admin_users/x` with `email: "brianwaithakamuiru@gmail.com", email_verified: false` -> `PERMISSION_DENIED`.
4. **Shadow field injection on task update**: `UPDATE /tasks/t1` adding ghost key `isVerifiedAdmin: true` -> `PERMISSION_DENIED`.
5. **Audit log tampering**: `UPDATE /activity_logs/log1` or `DELETE /activity_logs/log1` even by Super Admin -> `PERMISSION_DENIED`.
6. **Arbitrary wallet balance edit**: `UPDATE /wallets/w1` setting `availableBalanceKes: 999999` -> `PERMISSION_DENIED`.
7. **Unauthorized finance withdrawal approval**: `UPDATE /withdrawals/wd1` by `TASK_MODERATOR` -> `PERMISSION_DENIED`.
8. **Path ID poisoning**: `CREATE /tasks/../../../etc/passwd` or 500-char ID -> `PERMISSION_DENIED`.
9. **Blanket list query on PII**: `LIST /users` by non-admin authenticated user -> `PERMISSION_DENIED`.
10. **Role override by User Management Admin**: `UPDATE /admin_users/a2` by `USER_MANAGEMENT_ADMIN` changing role to `SUPER_ADMIN` -> `PERMISSION_DENIED`.
11. **Plaintext API key injection**: `CREATE /api_keys/k1` with missing or short `keyHash` (`"abc"`) -> `PERMISSION_DENIED`.
12. **PII exposure in messages**: `GET /messages/m1` by non-participant or non-authorized user -> `PERMISSION_DENIED`.
13. **Suspended user marketplace write**: Suspended user (`users/{uid}.status == "suspended"`) creating a task, bid, submission, dispute, or withdrawal -> `PERMISSION_DENIED`.
14. **Self-bidding / fake-task bidding / over-withdrawal**: Worker bidding on their own task or unpublished task, or requesting a withdrawal above `availableBalanceKes` -> `PERMISSION_DENIED`.
15. **Read-only auditor or non-Super Admin privilege leak**: `AUDIT_ADMINISTRATOR` (`email.view`) modifying `email_logs` or triggering `/admin/email/process-scheduled`, or non-Super Admin posting `/admin/announcements` -> `PERMISSION_DENIED` / `403 Forbidden`.
