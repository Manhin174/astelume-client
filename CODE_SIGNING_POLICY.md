# Code signing policy

Official signed Windows releases of Astelume are built exclusively on GitHub-hosted
Actions runners from tagged commits in [Manhin174/astelume-client](https://github.com/Manhin174/astelume-client).
The [release workflow](.github/workflows/release-windows.yml) requires the tag to
match the package version, including for manual runs. Local builds and uploaded
third-party binaries are ineligible.

For releases marked as signed, the [Foundation terms](https://signpath.org/terms)
require this attribution.

> Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/)

An unsigned release makes no claim of Foundation approval. Check the specific
release before installing.

## Scope

Only these project-built Windows executables receive Authenticode signatures.

| Executable | Distribution |
| --- | --- |
| `Astelume_*_x64-setup.exe` | NSIS installer |
| `astelume.exe` | Inside the Windows x64 portable ZIP |
| `remote-host.exe` | Inside the Windows x64 Remote Host ZIP |

ZIP containers, checksums, metadata and third-party libraries such as
`WebView2Loader.dll` are outside this signing scope. The SignPath artifact
configuration must restrict the three executable paths, enforce product name
`Astelume` and require the same product version across the build.

## Governance and approval

- The repository owner [Manhin174](https://github.com/Manhin174) must enforce
  MFA for all team members on GitHub and SignPath before enabling signing.
- Authors are repository collaborators with write access. Maintainers with
  maintain or admin access review contributions before merging, including
  dependencies, build scripts and workflow changes. Only reviewed commits may
  receive protected release tags.
- The owner is the signing approver. Every signing request requires manual
  approval in SignPath after checking the source repository, tag, commit,
  workflow run, tests and artifact list. The Actions token can submit requests
  but cannot approve them. SignPath controls the private keys. No signing key
  is stored in the repository, Actions secrets or build artifacts.
- Enable `SIGNPATH_ENABLED=true` only after configuring the GitHub connector,
  artifact restrictions and approval policy. Store `SIGNPATH_API_TOKEN` as an
  Actions secret and set `SIGNPATH_ORG_ID`, `SIGNPATH_PROJECT_SLUG` and
  `SIGNPATH_POLICY_SLUG` as repository variables. Failed signing or verification
  stops publication.

## Verify a download

Download the package and `SHA256SUMS.txt` from the same tagged
[GitHub Release](https://github.com/Manhin174/astelume-client/releases).
In PowerShell, substitute your package name, including the version. Compare
the complete SHA-256 with the matching filename before extracting or running it.

```powershell
Get-Content .\SHA256SUMS.txt
Get-FileHash .\Astelume_0.6.0_x64-setup.exe -Algorithm SHA256
```

For a signed release, check the installer or the extracted executable in
its directory. Expect `Valid` and the SignPath Foundation publisher.

```powershell
Get-AuthenticodeSignature .\Astelume_0.6.0_x64-setup.exe | Format-List Status,SignerCertificate
Get-AuthenticodeSignature .\astelume.exe | Format-List Status,SignerCertificate
Get-AuthenticodeSignature .\remote-host.exe | Format-List Status,SignerCertificate
```

A checksum alone cannot establish publisher identity. Stop if verification
fails. Report suspected tampering or vulnerabilities privately via
[GitHub Security Advisories](https://github.com/Manhin174/astelume-client/security/advisories).
Include the version, filename, observed digest and signature status. Omit secrets.

## Privacy and removal

An unconfigured desktop runs locally in demo mode. Online actions can send
prompts, selected files or credentials to the configured gateway or tools.
Remote Host connects to user-selected systems. Update checks request release
metadata from Astelume. External links open in the system browser and downloads
are subject to [GitHub's privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).
Review the policies of the services you enable and
[Microsoft's privacy statement](https://privacy.microsoft.com/privacystatement)
for the WebView2 runtime. Review proposed system changes before confirming them.
Restore any network or tool configuration you changed before uninstalling via
Windows Settings → Apps or stopping and removing an extracted portable directory.
