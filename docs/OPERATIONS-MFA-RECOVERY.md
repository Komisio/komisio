# Lost MFA device: operator recovery

## Optional assurance policy for store operators

Default off. Keep the private operator policy table empty and both rollout
switches unset. This policy adds a condition to interactive authorization.
It cannot grant roles or change membership. Enrolled accounts still require
their existing verification even without a policy.

1. Rehearse locally and in staging. Apply the migration before setting
   `KOMISIO_OPERATOR_ASSURANCE=true` on all application servers. This enables
   the web and mobile API response to the database decision. The database
   checks interactive sessions regardless of this switch. Check every
   supported client and the recovery route before allowing extra enrollment.
2. Select consenting human owners or administrators only. Send notice in
   advance and agree on the start and recovery process. Verify two separate
   authenticators on fresh logins, independent recovery and continuity for
   the last owner. Stop if a sole owner has no independent verifier or any
   supported client cannot recover. Never select devices, jobs or integrations.
3. An authorized operator records a selected membership, actual notice time
   and recovery check time in `komisio_private.operator_assurance` only at
   the agreed start. Record approvals in restricted operational audit storage.
   There is no client write interface. The database snapshots verified methods
   and checks the current role, token, live session and matching method.
   The rule follows that account across memberships. A demotion suspends it
   for that membership. Promotion restores it. Removing the membership
   deletes its selection. Other selected memberships remain independent.
   Previously authorized connector and direct store API commands retain
   their existing credential, scope, role and recorded assurance checks.
   They cannot act as interactive verification.
4. Test login, reads, writes, account switching and recovery before expanding.
   Pause for any lockout. A switched-off application check cannot remove a
   database requirement. Preserve the schema and existing protection.
   On device loss, verify identity independently, revoke affected sessions
   and use an approved remaining device. Review a replacement and renew
   every selected membership snapshot in a single transaction under operator
   supervision before relying on the replacement. If all devices are lost, follow verified operator recovery
   below before a separately approved policy exception and re-enrollment.
   Never automate a reset or remove protections across accounts.

## Optional backup authenticator

Sign-in offers verified authenticator apps in enrollment order. Users with a single
app keep the same prompt. Test the selection on every supported client, including
the recovery route, before enabling additional enrollment. The server setting
`KOMISIO_MFA_BACKUP_ENROLLMENT=true` enables the extra setup action on the account
page after verification. Leave it unset to keep the default. Turning the action
off preserves existing methods and the sign-in choice. Keep selection support
when rolling back. Test the new device on a fresh sign-in before relying on it.
If all verified methods are lost, follow the operator process below.

There is no self-service recovery. The store owner verifies
the person, an authorized operator removes the lost factor in Supabase, logs the
action, and the person re-enrols. This is a procedure, not a new application
permission or an authorization to reset any real account during development.

## Before changing anything

1. Open a restricted support record, not a public GitHub issue. Record the case
   ID, UTC time, environment/project, affected Auth user UUID, relevant store
   UUIDs, requesting person, verifying owner and acting operator. Minimize personal
   data; never attach passwords, tokens, TOTP seeds, QR codes or identity documents.
2. The store owner verifies the person through an established independent channel:
   in person where possible, or by contacting the person through previously known
   details. A new email address, caller ID, knowledge of a store name or a claimed
   urgent deadline is not sufficient. Record the method and the owner's explicit
   approval, not the secret or document used to verify it.
3. The operator independently confirms the approving owner's authority and matches
   the exact Auth UUID to the account. MFA belongs to the person's account across
   stores, not to one membership. Record that scope before approval; do not assume
   removing a factor affects only the requesting store.
4. Arrange a short attended recovery window with the person ready to re-enrol on
   a trusted device. If identity, authority or account matching is uncertain, stop.
   If the requester is the only owner, obtain an independently verified approval
   from the platform owner; do not let the requester approve their own reset.
   If no independent verifier is available, escalate without changing access.

Suspected theft, compromised email/password or an unexpected MFA reset request is
a security incident, not routine lost-device recovery. Escalate to the platform
owner for containment and session-revocation decisions before removing a factor.
Factor removal alone is not proof that existing sessions are invalidated; access
tokens can remain usable until expiry. See [Supabase sessions](https://supabase.com/docs/guides/auth/sessions).

## Operator: remove only the approved factor

1. Use your own MFA-protected Supabase operator account and select the recorded
   project/environment. This concerns a **project Auth user**, not the operator's
   Supabase platform account.
2. In **Authentication → Users**, open the user and compare the UUID with the
   approved case. Inspect the factor list and identify the approved lost factor.
3. Use the dashboard's MFA removal action and inspect its confirmation scope.
   Dashboard labels may change. If it would remove other factors, or the expected
   control is absent, stop and obtain a reviewed procedure/approval for that scope.
   Never delete the user, edit Auth tables with SQL, change membership or disable
   MFA enforcement to work around the dashboard.
4. Perform the confirmed removal once. Verify the approved factor is absent and
   record the factor ID, operator, UTC time and observed result in the case. If
   the response is ambiguous, inspect the factor list before repeating anything.
5. Preserve the available Supabase Auth audit reference alongside the support
   record. [Auth audit logs](https://supabase.com/docs/guides/auth/audit-logs) record
   authentication activity; check the actual event rather than assuming a custom
   Komisio access event exists. No app RPC currently logs dashboard resets.

Do not introduce a service-role key, admin endpoint, borrowed owner session or
automatic reset script. Routine factor removal is not account deletion.

## Person: re-enrol and verify

1. Sign in through the usual Komisio login on a trusted device. Retain the normal
   first-factor checks; an operator does not need the person's password.
2. Open `/account`, enable two-factor authentication, scan the QR code privately
   with the new authenticator and verify its current code. Never send the QR or
   code to support. If another verified factor still requires a challenge, use
   that factor; do not remove it merely to skip the challenge.
3. Sign out, then sign in again. Confirm a fresh session requires and accepts the
   new second factor before accessing store data. The operator records successful
   re-enrolment and the fresh-login result, without recording a code or token.
4. Confirm the original roles/stores are unchanged and notify the person through
   the established channel that recovery is complete. Close the case only after
   re-enrolment and fresh-login verification succeed.

Komisio currently enforces MFA once enrolled; it does not give this manual
recovery window a special restricted session. Do not resume normal store work
before re-enrolment. If it fails, keep the case open and escalate; never restore
the lost secret or weaken enforcement. See [Supabase TOTP enrolment](https://supabase.com/docs/guides/auth/auth-mfa/totp).

## Verification and stop conditions

Before external users, the owner/operator must exercise this procedure on a
dedicated synthetic staging user: verified old factor, approved removal, new
enrolment, fresh-login challenge, unchanged memberships and correlated support/
Auth logs. Also dry-run the refusal of an unverified requester and a wrong-project
selection without removing any factor. Record date, environment, case reference,
participants and results; keep personal or security details out of this repository.

Removing a factor cannot restore a lost authenticator secret. Re-enrolment
and a fresh MFA login are required.
