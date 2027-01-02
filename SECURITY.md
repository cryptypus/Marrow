# Security Policy

## Reporting a vulnerability

Use [Report a vulnerability](https://github.com/cryptypus/Marrow/security/advisories/new) to send a private report to the maintainer. Keep vulnerability details out of public issues, pull requests, and discussions.

Include the affected version or commit, steps to reproduce, and the impact. Use redacted examples and leave out credentials and personal data.

Start with the latest release, or the default branch if the project has no release. If you have only seen the issue in an older version, include that version in your report.

## Dependency maintenance

Monaco 0.58.0 vendors DOMPurify. The app's Vite alias selects the patched DOMPurify package for the editor bundle, and the pnpm override aligns Monaco's declared dependency with that package. Review both settings when upgrading Monaco.
