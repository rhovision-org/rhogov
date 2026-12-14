# Charter settlement evidence — integration review

This review branch combines the charter handoff work in RhoGov #120 with the
settlement dependency in #144. Neither pull request is merged by publishing
this branch. The public charter status remains pending.

## Reproducible local checks

Run npm install using the repository lockfile (npm ci), then:

    npm run typecheck
    npm test
    npm run test:charter-receipt

The focused suite uses deterministic HTTP fixtures and local storage. It does
not submit to any chain or establish a live-node acceptance result. It checks
receipt revalidation, opened/already discrimination, original-chain binding,
pinned block reads, closing result shape, matching opening/closing metadata,
the frozen electorate, matching raw ballot maps, and native weighted-majority
diagnostics. A reported majority remains pending.

## Evidence boundary

A finalized deploy's result channel is not independent authentication of the
contract that generated the result. Two block hashes do not prove causal
ancestry, the first close, or membership at the opening event. Group/4 and
Issue/4 have distinct state cells, and Issue/4 accepts a caller-supplied roll.

Before status promotion, require independently verified execution ordering or
a versioned guarded transition, binding the actual signed term and installed
contract identities. Also establish the original closing transition and
ratification policy, including deadline, abstention semantics and the treatment
of post-opening delegation and changes to weights. The pinned closing-block
tally is a diagnostic at post-state, not a certificate of execution-time weights.

The reference implementation is deliberately read-only for the closing audit.
No new contract ABI or production deployment is introduced.
