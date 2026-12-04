# Loop MCP agent instructions

Before an authorized push or PR creation, follow the [sensitive-data review](CONTRIBUTING.md#sensitive-data-before-upload). Run the repository scanner on the outgoing range, verify raw commit author and committer identities, and review PR text, attachments and intended staged or untracked content locally. Use synthetic fixtures and never print raw findings. Stop the upload if a finding or an inspection gap remains. An authorized scan does not authorize a push or publication.
