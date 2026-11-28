# Share2PDF

Paste a public ChatGPT, Claude or Gemini share link and download the chat as a PDF.

## Run
    npm install      # downloads Chromium via Puppeteer (~170 MB)
    npm start        # http://localhost:3000

Node 18+ required. Set PORT to change the port.

## How it works
The server only accepts https share URLs on chatgpt.com, chat.openai.com, claude.ai,
gemini.google.com and g.co. It opens the link in headless Chromium, waits for the chat to render,
unlocks inner scroll areas, hides fixed bars, forces light colors and prints to A4.

## Notes
- Works only for links that are publicly shared. Private or deleted chats fail.
- These sites sometimes show bot checks to headless browsers. If a link fails, try again,
  or add puppeteer-extra-plugin-stealth. Their page layouts also change, so the print cleanup may need tuning.
- A browser-only version can't work: these sites block cross-origin requests, so a server is required.
- On Linux servers, Chromium may need extra system libraries (see Puppeteer's troubleshooting docs).

## Where PDFs are saved
PDFs are saved to a folder of their own: `Downloads/Share2PDF` (inside your user Downloads folder). Change it any time in **Settings > Save location** (type a path or press Browse). Your choice is remembered in `data/config.json`. If the chosen folder is unavailable (for example an unplugged drive), the PDF is saved to the default folder instead and you are told.

## Recent and History
- **Convert** shows your 5 most recent PDFs, with search and a date filter.
- **History** lists every PDF (10 per page) with the same search and date filter. Each entry can be opened, shown in its folder, downloaded as a copy or removed from the list (the file itself stays in your folder).
- The list is stored in `data/history.json`.

## Updating
- **In the app:** Settings > Updates > Check for updates, tick what you want, Update selected. Restart the app afterwards.
- **In a terminal:** `npm run update` shows the outdated packages with arrow-key selection (Up/Down, Space to select, A for all, Enter to confirm). Options: `--check` (list only), `--all`, `--latest` (include major versions).
- **Windows menu:** press **U**.
- `node cli.js` opens a small menu with Update and Save location. `node cli.js folder "D:\PDFs"` sets the save folder directly.

The app only answers requests from the computer it runs on, because it can open files, change folders and run npm.

## Avoiding "verify you are human"
- The browser profile is stored in `.browser-profile/` (change with `PROFILE_DIR`), so a check you pass once is remembered after restarts. Delete the folder to reset it.
- Use the visible run (**V** in the menu) to pass a check by hand, then convert again.
- Google Chrome is used automatically by the Windows menu if installed. Elsewhere set `USE_CHROME=1` or `CHROME_PATH=/path/to/chrome`.
- Avoid VPNs/cloud servers and many rapid conversions.

## Desktop shortcut with a menu (Windows)
1. Keep this folder where you want it (the shortcut points to it).
2. Double-click `create-shortcut.bat`. A "share2pdf" shortcut appears on your Desktop (and a copy in this folder). If PowerShell is blocked on your PC, this launcher gets around that. `menu.bat` opens the menu directly without any shortcut.
3. Open the shortcut. Pick an option with Up/Down and Enter, or press its letter:
   - **R** Run: installs dependencies on first use, starts the server in the background, opens http://localhost:3000
   - **V** Visible run: same as Run, but shows the browser window. Use it if a site shows a "verify you are human" check: pass the check once in that window, then convert again
   - **S** Stop: stops the server and its Chromium processes
   - **L** Logs: shows the live log; press any key to return
   - **E** Exit: closes the menu (it asks whether to stop a running server)

The shortcut uses `share2pdf.ico` (the blue page icon). If you re-run `create-shortcut.bat` and the Desktop still shows the old icon, press F5 on the Desktop.

Links are checked before converting. You get a specific message for private chat links (`/c/...`, `/chat/...`), links that are not share links, incomplete links, deleted or unshared chats, and chats that need a login.

The log is written to `share2pdf.log` in this folder. To use another port, set `PORT` before starting the menu.
