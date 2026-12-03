# GoVue's OAuth dependency patch

This is the published `nsh-oauth2` 0.2.0 crate from crates.io, under the included
Apache-2.0 license. `Cargo.toml` comes from the release's `Cargo.toml.orig`.
The upstream source, README, license, and tests are unchanged.

Release provenance:

- Upstream commit: `bcc6ef1adb4f26384c26b540c3595d4a5beff33d`.
- Crates.io SHA-256: `09f0cc09a05560578c9fcce3636e15de5d50c5a1e0e5cee0fa46fe4f279986e2`.

The only manifest changes set `default-features = false` on
`nsh-platform-android` and `nsh-platform-ios`. The published manifest enables
their defaults, which turn on QuickJS, its cryptography, and compression in
GoVue's Rust hosts. OAuth uses Android Custom Tabs or iOS
`ASWebAuthenticationSession`; it needs no JavaScript VM. GoVue's app manifest
selects its platform features explicitly.

`native-shell/app/Cargo.toml` applies this copy through `[patch.crates-io]`.
When upgrading OAuth, keep these flags disabled on both platforms, or remove
the patch once the upstream release disables them itself. Verify the production
Android and iOS trees (`cargo tree --edges normal,build --target TARGET`) contain
no `nsh-js` or `quickjs-*` packages. Run the upstream callback/cancellation tests
and mobile release builds.

To run the included upstream tests, copy this directory to
`.cache/oauth-defaults-tests/`, append an empty `[workspace]` table to that copy's
manifest, and run `cargo test --manifest-path .cache/oauth-defaults-tests/Cargo.toml
-- --test-threads=1`. This keeps dependency tests outside GoVue's root workspace.
