# Security Requirements Checklist: Team Login

**Purpose**: Unit-test the security requirements of the spec for completeness, clarity and testability before planning
**Created**: 2026-12-11
**Feature**: [spec.md](../spec.md)

**Review Ownership**: This checklist is a reviewer-owned requirements-quality review artifact. Mark an item `[x]` only when the reviewer determines the requirements-quality criterion is satisfied.
**Marker Semantics**: `[x]` means the criterion has been reviewed and satisfied for requirements quality. It does not mean implementation work is complete.

## Authentication

- [x] CHK001 Is the password length range stated with both bounds? [Clarity, SR-001]
- [x] CHK002 Is the behaviour defined when the breach-check service is unavailable? [Edge Case, Spec §Edge Cases]
- [x] CHK003 Is one generic sign-in failure message required for unknown email, wrong password and deactivated account? [Completeness, SR-004]
- [x] CHK004 Is the sign-in rate limit quantified (attempts, window, key) and is spoofing of the client address addressed? [Measurability, SR-003, SC-004]
- [x] CHK005 Is it stated that passwords are never accepted on the command line? [Completeness, US2-AS4]

## Session management

- [x] CHK006 Are session lifetime and renewal defined? [Clarity, FR-010]
- [x] CHK007 Is immediate server-side revocation required for deactivation, temporary password and password change, with a measurable bound? [Measurability, SR-007, SC-003]
- [x] CHK008 Are cookie attributes and cross-origin request rejection specified? [Completeness, SR-006]

## Authorization

- [x] CHK009 Is the list of routes reachable without a session explicit and closed? [Clarity, FR-011]
- [x] CHK010 Is it required that every authorization decision is made on the server? [Completeness, SR-008]
- [x] CHK011 Are self-deactivation and deactivation of the last active member excluded? [Edge Case, FR-007]
- [x] CHK012 Is the forced password change scoped (which pages remain reachable)? [Clarity, US4-AS2]

## Invites

- [x] CHK013 Are token entropy, storage form, single use, email binding and expiry all specified? [Completeness, SR-005]
- [x] CHK014 Are concurrent invite creation and accept-versus-revoke races given a defined outcome? [Edge Case, Spec §Edge Cases]
- [x] CHK015 Is the behaviour defined when an invite is opened by someone already signed in? [Edge Case, Spec §Edge Cases]

## Audit and secrecy

- [x] CHK016 Are the recorded event types enumerated with their fields? [Completeness, FR-009, SR-009]
- [x] CHK017 Is append-only behaviour of the event log required? [Clarity, SR-009]
- [x] CHK018 Is it stated where secrets must never appear (logs, errors, URLs, responses)? [Completeness, SR-010]
- [x] CHK019 Is the redirect target after sign-in constrained? [Completeness, SR-011]
- [x] CHK020 Is startup refusal without the authentication secret in production required? [Completeness, SR-012]

## Abuse cases

- [x] CHK021 Does every abuse case listed in the spec map to at least one requirement? [Traceability, Spec §Security Requirements]

## Notes

- Reviewed 2026-12-11 against spec.md including the Clarifications session; no gaps found.
