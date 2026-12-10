# Savault Global

Archive a public YouTube video, playlist or web article into a local folder of readable Markdown. Each note keeps its source URL, author, dates and tags. Search your vault for free. Keep the files in any editor.

![Savault Global CLI v1.0.0 demo: archive public articles to local Markdown, open in Obsidian, search locally, and query with Claude Code or Cursor](docs/savault-demo.gif)

## Try the CLI

Download and extract the [v1.0.0 CLI archive](https://github.com/dreambridgelab/savault/releases/download/v1.0.0/Savault-Global-CLI.zip). With Node.js 20.18.1 or later, run these commands inside its extracted package folder.

```sh
node bin/savault.js save https://www.iana.org/help/example-domains --out ./library
node bin/savault.js save https://www.iana.org/domains/reserved --out ./library
node bin/savault.js search domain --out ./library --html ./results.html
```

Open `./results.html` to follow either source, or open the saved `.md` files in `./library`.

![Local Savault search report showing two saved IANA pages and their source URLs](docs/public-search.png)

## Agent Skill

The [savault-vault Skill](skills/savault-vault/SKILL.md) uses the installed CLI. Copy the full [Skill directory](skills/savault-vault/) into your agent's skills folder. Its [MIT license](skills/savault-vault/LICENSE) covers the files shipped in that directory. The CLI and desktop app have separate licensing. See the [release](https://github.com/dreambridgelab/savault/releases/tag/v1.0.0) for their distributions.

**Free Starter** includes 50 cumulative distinct source saves and unlimited local searches. It needs no account. Saving the same source again updates its note and preserves your edits. **Savault Pro** costs USD 9 once for two devices. It unlocks unlimited saves, Obsidian and Notion export, summaries, timestamped highlights, citation-backed answers, creator studies, reversible organization and your choice of model. Lifetime access includes v1.x updates.

## Desktop

Extract the Windows x64 archive and open **Savault Global.exe**. On macOS, choose the Apple Silicon or Intel archive to match your Mac. Place the extracted app in Applications. The candidate release is unsigned for Windows and ad-hoc signed on macOS. Public distribution and verification on both Mac architectures are release gates.

Paste a public link into **Save & Sync**. Open **Vault & Search** to inspect the Markdown and follow the original link. The active vault defaults to `Documents/Savault Vault`. Change it in **Settings**. Enter the full key from your purchase receipt under **Pro activation**.

## Command line

For the prebuilt CLI archive, extract the folder, run `npm link --offline --ignore-scripts` inside it, then run `savault status`. You can also run `node bin/savault.js` inside the folder with no global install. The CLI requires Node 20.18.1 or later. Building the Electron desktop project requires Node 22.14 or later.

```sh
savault save "https://example.org/article" --out ./library
savault sync "https://www.youtube.com/playlist?list=PLAYLIST_ID" --out ./library
savault search "sampling" --out ./library --html ./results.html
savault ask "What do my notes say about sampling?" --out ./library
savault summary "https://example.org/article" --out ./library
savault video "https://www.youtube.com/watch?v=VIDEO_ID" --captions talk.vtt --out ./library
savault creator distill --creator "Speaker Name" --out ./library --output ./study.md
savault organize --out ./library
savault organize --undo --out ./library
savault export obsidian --library ./library --vault ./obsidian --create-vault
savault export notion --library ./library --output ./notion-import
```

Add `--json` for structured errors. Successful commands return JSON. Public video saves archive available captions and metadata. Some publishers restrict captions or public playlist pages. A partial playlist response includes its scope. For an authorized transcript, pass a local VTT or SRT. Optional full playlist pagination uses the owner's YouTube Data API key from `YOUTUBE_API_KEY`.

## Providers and destinations

The default offline engine extracts passages directly from saved text. Cloud providers receive the selected evidence when you invoke a model feature. Ollama can process requests on this machine. Model and Notion keys are held in the current user's local configuration. Preserve the permissions on that folder. The desktop and CLI share the same entitlement and vault. `SAVAULT_HOME` and `SAVAULT_LIBRARY` can select an isolated configuration and library.

Set a provider with **Settings → Bring your own key** or run `savault provider openai --model MODEL --key-stdin` with a secret delivered on standard input. Supported provider names are `openai`, `anthropic`, `openrouter`, `gemini`, `ollama` and `offline`. Use `compatible` with an HTTPS endpoint for compatible services, or a loopback HTTP endpoint on this device. `hosted` accepts an operator-provided compatible endpoint and entitlement token for optional hosted usage. Provider fees are separate from the lifetime license.

Obsidian export creates source callouts and a linked library index. The Notion file export produces a CSV and one Markdown page per saved item. For direct sync, share a Notion data source with your integration and set the token and data source ID in desktop settings. The data source needs a title property, a **Savault ID** text property and a **Source URL** URL property. Use `savault export notion-online preview --library DIR --data-source ID --all` before applying from a terminal. The apply command uses the returned confirmation hash and the same selection.

## Build from source

```sh
npm ci
npm run verify:cli
npm start
npm run build:win
# On a native macOS runner
npm run build:mac
```

Use the native Windows or macOS build command for the current processor architecture. The manual release workflow produces Windows x64, macOS arm64 and macOS x64 archives. Check the generated SHA-256 files before distribution.

Dream Bridge Labs LLC · [Savault and support](https://yourdreamlab.net/apps/savault/)
