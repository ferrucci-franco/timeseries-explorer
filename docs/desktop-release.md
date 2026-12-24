# Full Desktop release procedure

## Supported release targets

The tagged release workflow builds these Full Desktop artifacts:

- `Unditas-<version>-setup-x64.exe`
- `Unditas-<version>-portable-x64.exe`
- `Unditas-<version>-mac-x64.dmg`
- `Unditas-<version>-mac-x64.zip`
- `Unditas-<version>-mac-arm64.dmg`
- `Unditas-<version>-mac-arm64.zip`
- `Unditas-<version>-linux-amd64.deb`
- `Unditas-<version>-linux-x86_64.AppImage`

The files are named after the product (`build.productName` in `package.json`). Releases up to 0.8.0 were published as `Time.Series.Explorer-<version>-…`, the app's name before 1.0.0.

GitHub Releases is the distribution source. Generated binaries are never committed to Git.

## Release checklist

1. Freeze feature work and update `package.json`, `package-lock.json`, `APP_VERSION`, the Desktop manifest and release notes to the same semantic version.
2. Run `npm ci`, `npm run test:release`, `npm audit --omit=dev --audit-level=critical`, and `npm run build:web` from a clean checkout.
3. Build the local target with the matching command: `npm run desktop:dist:x64`, `npm run desktop:dist:macos:x64`, `npm run desktop:dist:macos:arm64`, or `npm run desktop:dist:linux:x64`. Generate hashes with `npm run desktop:checksums`.
4. The tagged `Release Full Desktop` workflow builds Windows, macOS Intel, macOS Apple silicon and Linux x86_64 on native runners, inspects each packaged runtime, generates per-target SHA-256 files and attaches all artifacts to one GitHub Release.
5. Smoke-test the setup/portable artifacts on their target platforms, including offline startup, local files, save/restore, Live Update and uninstall where applicable.
6. Commit and push the release source to `main`.
7. Create and push the matching `v<package-version>` annotated tag.
8. Verify the release downloads, GitHub Pages Desktop link and release notes, and the Zenodo DOI the `zenodo` job adds to them (see below).

## Zenodo archive and DOI

Each stable release (a `v*` tag without `-`) is archived on Zenodo by the
`zenodo` job of `Release Full Desktop` (`.github/workflows/zenodo.yml`,
`scripts/zenodo-publish.mjs`), through Zenodo's REST API rather than its GitHub
integration. All the releases are versions of one Zenodo record: each version
gets a DOI of its own, and the record a concept DOI that always resolves to the
latest. The archive holds the tag's source (`git archive`) and the user manual
PDF when the release carries it; the metadata come from `CITATION.cff`, the
version and date from the tag. The DOIs are then added to the GitHub Release's
notes. The concept DOI is [10.5281/zenodo.25616694](https://doi.org/10.5281/zenodo.25616694), the one README.md,
PUBLICATION.md, CITATION.cff, codemeta.json and the app's Help give: they need no
change at a release.

If the `zenodo` job fails, run *Actions → Archive on Zenodo → Run workflow* from
`main`, with the tag and the target `zenodo`: running the failed job again uses
the script as it was at the tag.

Set up once, in the repository's *Settings → Secrets and variables → Actions*:

1. **Try it on the sandbox.** Create a personal access token on
   <https://sandbox.zenodo.org> (*Account → Applications → Personal access
   tokens*, scopes `deposit:write` and `deposit:actions`) and save it as the
   secret `ZENODO_SANDBOX_TOKEN`. Run *Actions → Archive on Zenodo → Run
   workflow* with an existing tag and the target `sandbox`, and check the record
   it creates there. Sandbox DOIs are not real ones.
2. **The real one.** Create the same token on <https://zenodo.org> and save it as
   the secret `ZENODO_TOKEN`. From then on every stable release is archived when
   its tag is pushed.

Without `ZENODO_TOKEN` the job says so and does nothing: a release is never
blocked by its archive. The record is found among the token owner's uploads by
its title; to add the versions to a record made another way (by hand, or by
the GitHub integration), set the repository variable `ZENODO_RECORD_ID` to the
id of any published version of it. Running the job again for a version already
archived reports its DOI and makes no second one.

## Signing policy

Beta builds may be published unsigned when the release notes clearly disclose the Windows SmartScreen and macOS Gatekeeper warnings and checksums are provided. A broadly promoted stable release should be Authenticode-signed, macOS-signed and notarized. Signing credentials belong only in encrypted GitHub Actions secrets and must never be committed.

The runtime isolation and current dependency-audit exception are documented in [desktop-security.md](desktop-security.md).

## Updates

The beta channel uses manual updates. Every release is immutable and tied to an annotated Git tag. Users obtain newer versions from GitHub Releases; the web manifest points to the recommended installer and exposes the platform assets once that release has been published.

## Rollback

If a release is defective, mark it as a prerelease or remove it from the recommended web manifest, restore the manifest to the previous known-good version, and redeploy Pages. Do not reuse or move an existing release tag; prepare a new patch version after fixing the problem.
