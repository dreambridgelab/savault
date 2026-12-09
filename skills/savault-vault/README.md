# Savault Vault agent skill

This MIT-licensed skill gives a coding agent a short, repeatable workflow for Savault Global 1.0.0. It calls the local CLI and shares the desktop app's vault and license.

1. Extract the Savault CLI archive. In that directory run `npm link` using Node.js 22.14 or newer. Run `savault status --json`.
2. Copy the entire `savault-vault` directory into the agent's project skills directory. Common locations are `.claude/skills/` for Claude Code, `.agents/skills/` for Codex, `.cursor/skills/` for Cursor and `.agent/skills/` for Antigravity. If the client uses a custom skills directory, install the same folder there.
3. Reload the agent, supply your public URL and folder paths, then ask “Save this YouTube playlist to my Obsidian vault and summarize the speaker's core mental models with timestamps.”

Local Markdown and search are available on Free Starter. Advanced research, destinations and BYOK use the installed app's Pro entitlement. The skill never stores a credential.

Dream Bridge Labs LLC · https://yourdreamlab.net/apps/savault/
