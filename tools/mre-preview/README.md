# Standalone local Profile A preview (prototype)
An ordinary synthetic probability calculator, separate from the normal RhoGov
app and voting, trust, wallet, storage and node code. The adapter calls the
existing initialized QOS wasm-bindgen module; it never computes a fallback.

Source baseline: RhoGov 8a76adca9a66a9f73bdaece71e02e5ff5aee34fd.
Build math only from reviewed source QOS 7dc78f0d569fd67fa92785871f2d44285080f043.
The QLF vector file is from that exact source; SHA-256
99b85c395e792eed8b30708d493c03f87d778965634b6db449a04d77759d832f.

## Local pure tests (in this prototype)
- Existing adapter: node --import tsx tests/mre-adapter.test.ts
- Fixture transport: node --import tsx --test tests/mre-browser-adapter.test.ts
The fixture suite supplies expected values to exercise transport, **not** mathematics.

## Isolated hosted qualification procedure
1. Check out the reviewed RhoGov candidate and QOS source pin separately.
2. Use the same reviewed Rust/wasm-pack and Node tool versions as the QOS Profile A job.
3. Build workspace crate mre-core using QOS's existing browser wasm-bindgen
   entrypoint: wasm-pack build crates/mre-core --target web --out-dir "$RHOGOV/tools/mre-preview/generated" -- --features wasm --locked
   from the pinned QOS checkout. Record source and output SHA-256.
4. Use existing locked RhoGov node dependencies and Chromium runner. Run
   node tools/mre-preview/build.mjs. If comparing to a selected reproducible
   artifact, set MRE_WASM_SHA256 to the approved digest.
5. Run node --test tests/mre-browser-preview.browser.mjs. It uses an isolated
   in-memory local route, blocks any external route, and enters all 12 vectors
   through the standalone page and existing previewMre adapter. Require actual
   initialized WASM, exact rational matches and appliedToTally:false.
6. Retain only ordinary source/vector/binary digests and test counts. No publish,
   native integration, vote-weight change, governance decision or deployment.

## Optional package command (local candidate)
The qualification run on candidate 46abd7921766efab787b6863ba6b8c218c4485c0
passed all twelve actual Chromium WebWASM vectors. See the
[qualification receipt](https://github.com/rhovision-org/rhogov/actions/runs/51961093482/artifacts/17916499080).
The receipt applies to that candidate, not this additional packaging proposal.

With the exact generated QOS browser binding above in `tools/mre-preview/generated/`,
run `npm run mre:preview:build`. This command requires the qualified vector
digest, prints the WASM digest (which varies with the Rust release and cargo home
path, so it is recorded rather than required) and produces only `tools/mre-preview/dist/`. Serve that directory
on localhost (for example, `python3 -m http.server 4178 --bind 127.0.0.1 --directory tools/mre-preview/dist`) for manual preview; do not copy it
into the default app or publish it. It does not require a wallet, user data,
or network node. The ordinary RhoGov build and Pages workflow stay unchanged. The separate,
path-scoped pull-request check qualifies the optional preview and verifies that
the ordinary app still builds without a separate MrE WASM artifact.
Run `npm run mre:preview:test` for the two local adapter/transport checks.
