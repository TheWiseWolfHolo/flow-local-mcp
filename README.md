# Flow Local MCP

[简体中文](README.zh.md) · [Quick start](#quick-start) · [MCP tools](#mcp-tools) · [Recovery](#recovery) · [MIT](LICENSE)

Give a coding agent access to **one Google Flow project** from your machine. Check the current credit quote, verify an image against its exact prompt, and save the 1K original. Use the same jobs from a terminal or an MCP client over stdio.

The [starter configuration](flow.config.web-inspection.example.json) **cannot submit a generation**. With submission enabled, the preview supports one text-only **Nano Banana 3** image at **1K · 16:9 · x1**, and only when Flow quotes **0 credits**. A quote is not a billing receipt. Reference edits, layer extraction, SVG, depth maps and video are outside this live workflow.

## How it runs

- **One sign-in, reusable session.** Sign in yourself in a dedicated Chrome profile. Playwright starts it on demand, reuses it in the same MCP process and closes it after 180 idle seconds by default. The Chrome window is visible unless you opt in to headless mode. You don't need to keep Chrome running or give the agent control of your desktop.
- **One request, one local job.** A stable `requestId` maps to a SQLite job. If a click may have reached Flow, the tool won't click again to resolve an uncertain result.
- **No extra model call.** The server reads the web controls directly. It doesn't ask for API keys, export cookies or fall back to a paid API. Google still processes your submissions, and your MCP client may retain tool inputs.

## Quick start

Use Node.js 22.13+ (24 recommended), npm, desktop Chrome and an account with Flow access. These commands use Windows PowerShell and the English desktop UI.

```powershell
git clone https://github.com/TheWiseWolfHolo/flow-local-mcp.git
cd flow-local-mcp
npm ci --ignore-scripts
if (-not (Test-Path flow.config.json)) { Copy-Item flow.config.web-inspection.example.json flow.config.json }

$dir = (node src/cli.mjs profile | ConvertFrom-Json).profileDir
$chrome = Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'
& $chrome "--user-data-dir=$dir" --new-window 'https://flow.google.com/'
```

1. Adjust `$chrome` if necessary. In the new window, sign in and open a dedicated project. Choose the standard image composer (Flow Agent off), Nano Banana 3, 1K, 16:9 and x1. Leave the prompt and attachments empty.
2. Edit `targetUrl` in `flow.config.json` to the exact project URL: `https://flow.google.com/project/<project-uuid>`, without query parameters or a fragment. Close every window using **that profile**.
3. Run `node src/cli.mjs doctor`. Look for `pageReady: true` and `settings`. In inspection mode, `ready: false` is expected: generation is disabled.

### Connect an agent

For clients using `mcpServers`, replace both example paths with absolute paths to your checkout. Restart the server after any configuration change.

```json
{
  "mcpServers": {
    "flow-local": {
      "command": "node",
      "args": ["C:/tools/flow-local-mcp/src/cli.mjs", "--config", "C:/tools/flow-local-mcp/flow.config.json", "mcp"]
    }
  }
}
```

Try asking: **“Check Flow's current model, size, output count and credit quote. Don't generate anything.”**

After signing in, set `"browserHeadless": true` in your local configuration if you prefer no visible window. It still uses Chrome and the same dedicated profile. Restart the MCP and run `flow_doctor` to verify access. If Google asks for sign-in or verification, release the session and reopen the dedicated profile manually; the MCP does not switch to a visible window or retry a submission on its own. For a series of operations, keep one stdio MCP process open instead of invoking one CLI process per command.

## MCP tools

| Task | Tool | CLI |
| --- | --- | --- |
| Inspect the project without submitting | `flow_doctor` | `doctor` |
| Check an existing image by media UUID and exact prompt | `flow_web_verify_result` | `verify-web-result MEDIA_ID SPEC.json` |
| Recheck and save the 1K original, never an upscale | `flow_web_download_original` | `download-web-original MEDIA_ID SPEC.json` |
| Create or reuse an offline job | `flow_plan` | `plan REQUEST_ID SPEC.json` |
| Send an approved job once | `flow_submit` | `submit JOB_ID SPEC.json` |
| Read progress, optionally refresh from Flow | `flow_status` | `status JOB_ID [--refresh]` |
| Save a completed job's verified output | `flow_download` | `download JOB_ID` |
| Close the dedicated browser, keeping the profile | `flow_release_browser` | Automatic on CLI exit |

The two `flow_web_*` tools require `flowWebInspection`. They take `mediaId` and `expectedPrompt`. Use the image's media UUID, **not** the editor URL's final ID. To save an original, call the download tool directly: it checks the exact prompt as part of the download, so a separate verification call is unnecessary. The CLI reads the expected prompt from the JSON file's `prompt` field.

## Optional: submit one image

Only enable automation where permitted. In `flow.config.json` set **both** `flowWebSubmit` and `liveUiEnabled` to `true`. Keep `flowWebInspection: true`, `allowedKinds: ["image"]` and both credit limits at zero. Run `doctor` again; check `ready: true`, the aspect ratio and quote before proceeding.

Review [the example request](prompt.example.json) first. These commands perform a real submission. Run them one at a time in an interactive terminal:

```powershell
$job = node src/cli.mjs plan first-image-01 prompt.example.json | ConvertFrom-Json
$job
node src/cli.mjs approve $job.jobId prompt.example.json
node src/cli.mjs submit $job.jobId prompt.example.json
node src/cli.mjs status $job.jobId --refresh
# Only when state is completed:
node src/cli.mjs download $job.jobId
```

With MCP, call `flow_plan` with `requestId` and `spec`. In default `operator` mode, approve the exact same spec in your terminal; approval is not an MCP tool. Call `flow_submit` with the returned `jobId`, then use `flow_status` with `refresh: true`. Follow `nextAction`. Reuse the request ID for the same operation and supply the original spec again if the in-memory copy has expired.

## Recovery

**Don't submit again if the result is unclear.** For `unknown`, refresh the same job. For `ambiguous`, inspect Flow yourself. If you can identify the exact image, use the two `flow_web_*` tools to verify and download it without generating again. This does not change the original job's state. After checking Flow, `abandon JOB_ID --checked-flow` releases the local lock only; it cannot cancel a remote job or undo a charge.

**What was tested:** On Windows, a manually generated image was verified and downloaded through MCP. In a separate live test, one automated click produced one image at a displayed quote of 0 credits. The initial receipt was ambiguous. A separate read-only check matched the exact prompt and retrieved the original. Automatic result matching was not proven end to end in that run.

## Development and privacy

`npm test` runs local tests; `npm run bench` measures local browser overhead, not Google's generation speed. If browser tests skip, install test Chromium with `npx playwright install chromium` or set `FLOW_TEST_CHROMIUM` to a trusted executable. [Generic bindings](flow.config.example.json) are test examples, not the live Flow configuration.

Keep `.flow/`, `flow.config.json`, `jobs/`, `inputs/` and `outputs/` private. The browser profile contains your sign-in. Never attach profiles, real prompts, signed URLs or private images to bug reports. If Google requests verification, complete it yourself.

Independent project, not affiliated with Google. [MIT License](LICENSE).
