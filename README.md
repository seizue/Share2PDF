# Share2PDF

Paste a public ChatGPT, Claude or Gemini share link and download the chat as a PDF.


<img width="1366" height="737" alt="explorer_fDPtcaqLoH" src="https://github.com/user-attachments/assets/87d7ffba-350c-4992-9d78-3e0ddd5cb031" />

## Run
    npm install      # downloads Chromium via Puppeteer (~170 MB)
    npm start        # http://localhost:3000

Node 20+ required. Set PORT to change the port.


## Where PDFs are saved
PDFs are saved to a folder of their own: `Downloads/Share2PDF` (inside your user Downloads folder). Change it any time in **Settings > Save location** (type a path or press Browse). Your choice is remembered in `data/config.json`. If the chosen folder is unavailable (for example an unplugged drive), the PDF is saved to the default folder instead and you are told.


## Desktop shortcut with a menu (Windows)

<div align="center">
    <img width="650" height="350" alt="WindowsTerminal_IADmGNgRvA" src="https://github.com/user-attachments/assets/4c213fcc-0522-4821-a607-cee660a8ca24" />
</div>

1. Keep this folder where you want it (the shortcut points to it).
2. Double-click `create-shortcut.bat`. A "share2pdf" shortcut appears on your Desktop (and a copy in this folder). If PowerShell is blocked on your PC, this launcher gets around that. `menu.bat` opens the menu directly without any shortcut.
3. Open the shortcut. Pick an option with Up/Down and Enter, or press its letter:


The shortcut uses `share2pdf.ico` (the blue page icon). If you re-run `create-shortcut.bat` and the Desktop still shows the old icon, press F5 on the Desktop.
The log is written to `share2pdf.log` in this folder. To use another port, set `PORT` before starting the menu.
