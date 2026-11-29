# PrivaGuard AI — User Guide (v8.6)

> **Safe-Document-First Hybrid AI Studio — sanitize confidential files locally in browser RAM, export in your exact format, and run Cloud AI with 0 detected raw PII leaving your device.**

- **Live App:** https://buildhybridai-tuananh.web.app
- **Source & Benchmarks:** [README.md](../README.md)

---

## 1. Getting Started

### Option A — Use the Live Web App (Recommended)
1. Open [https://buildhybridai-tuananh.web.app](https://buildhybridai-tuananh.web.app) in any modern browser (**Chrome Desktop** unlocks background on-device Gemini Nano).
2. No sign-up required. Optional cloud snapshot history uses Firebase Anonymous Auth automatically in **`Hybrid`** mode.

### Option B — Run Locally
```bash
npm install
npm run dev
```
Open `http://localhost:5173`. If Firebase App Check blocks requests on `localhost`, open **`Rules`** in the top bar and paste your App Check Debug Token.

Run the full verification gate (TypeScript, 55 unit tests, regex eval, context eval, 1,000-doc stress test, and production build):
```bash
npm run verify
```

---

## 2. Enabling On-Device Gemini Nano (Chrome Built-in AI)

PrivaGuard AI works out-of-the-box in any browser using its fast Tier 0/1/1.5 Context Guard (including accented & unaccented Vietnamese names, DOBs, IDs, bank accounts, addresses, and schema-aware spreadsheets). To add background **on-device Gemini Nano** semantic discovery and full offline AI analysis:

1. In Chrome Desktop, open `chrome://flags/#prompt-api-for-gemini-nano` → **Enabled**.
2. Open `chrome://flags/#optimization-guide-on-device-model` → **Enabled BypassPerfRequirement**.
3. Relaunch Chrome and reload PrivaGuard AI so Chrome downloads the local model once.

---

## 3. Core Workflow (3 Fast Steps)

### Step 1 — Upload or Paste Your Document (Left `Source` Pane)
- **Drop or upload local files:** Supports **PDF** (`.pdf`), **Word** (`.docx`), **Excel** (`.xlsx`), **CSV** (`.csv`), **JSON** (`.json`), **Markdown / Code / Text** (`.md`, `.txt`, `.env`, `.log`), and **Images** (`.png`, `.jpg`, `.webp`). Parsing runs 100% locally in browser RAM.
- **Try 1-click samples:** Load **`NDA PDF`**, **`ID image`**, or built-in text samples.
- **Visual PDF & Image Masking:**
  - On PDFs, toggle **`Cover area`** to drag manual black boxes over signatures, stamps, or scanned pages (scanned image-only PDFs automatically show a clear warning banner).
  - On images, open **`Auto-detect / mask areas`** to run local `tesseract.js` (`eng+vie`) OCR with full Tier 1.5 detection (names, DOBs, addresses, CCCDs, phones, emails) and download directly via **`Download safe PNG`**.

### Step 2 — Inspect & Export Immediately (Right `Safe Output` Pane)
Your sanitized document appears immediately on the right side-by-side with the source:
- **Click any highlighted item** on the left preview to **Keep visible (Whitelist)** for the current session.
- **Customize precision rules (`Rules` drawer in the top bar):**
  - **Protection profile:**
    - **`Standard`** *(default)* — ideal for AI analysis; masks PII & secrets while preserving contract dates and financial totals.
    - **`Strict share`** — ideal for public/external release; masks labeled salaries, bid/deal amounts, test cards, and all PII.
    - **`Dev logs`** — ideal for debugging; masks API keys, tokens, DB URIs, emails, and public IPs while keeping prose and RFC 1918 lab IPs intact.
  - **Output mask style:** Switch between **`[TOKEN_1]`** (preserves entity links for AI & click-to-peek) and **`██████`** (solid blackout across Text, PDF, DOCX, XLSX, CSV, and JSON).
  - **Hide custom word (`+ Hide`):** Instantly mask any project codename, class code, or internal keyword across all formats.
  - **Searchable RAM Vault:** Filter hidden items by name, ID, or token and whitelist individual entries with 1 click.
- **Export (`Export safe file` or `Copy safe`):** Download in the **exact original format** (`.pdf` up to 120 pages seamlessly beyond the fast 25-page preview, `.docx`, `.xlsx` including charts/definedNames/tab names/pivotCache, `.csv`, `.json`) or convert cross-format to `.pdf`, `.docx`, `.md`, `.txt`, or `.json` — with document metadata (`core.xml`, `app.xml`, PDF author/title) scrubbed locally.

### Step 3 — Optional Hybrid AI Risk Check (`AI risk check` Tab)
Switch to **`AI risk check`** whenever you want a structured SOC2/GDPR/HIPAA/PCI-DSS/OWASP audit or executive summary on your safe tokens:
- **`Hybrid` mode (Topbar):** Local redaction + silent on-device Nano + Cloud Gemini streaming JSON Risk Card over safe tokens (`0 detected raw PII` sent). Click any `[TOKEN_N]` chip to peek locally or toggle **`Peek all`**, ask follow-up questions (automatically scrubbed locally too), and optionally save an **Anonymized Cloud Snapshot** to **`History`**.
- **`On-Device` mode (Topbar):** Persisted across reloads. Lazily defers all Firebase SDK initialization (`App`, `App Check`, `Remote Config`, `Firestore`, `AI`) so reloading in `On-Device` mode emits **0 outbound cloud requests** and runs strictly offline via PWA + Chrome Built-in Gemini Nano.

---

## 4. Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl + Enter` *(macOS: `Cmd + Enter`)* | Run **`AI risk check`** |
| `Esc` | Close active drawer or modal |

---

## 5. How to Verify Zero-Leak Yourself (DevTools Check)

1. Open Chrome DevTools (**`F12`**) → **Network** tab (`Fetch/XHR`).
2. Switch the topbar to **`On-Device`**, reload the page, and upload a file → confirm **0 network requests** are sent.
3. Switch back to **`Hybrid`**, run **`AI risk check`** on `NDA PDF`, and inspect the outgoing Gemini payload in **Network** → confirm only placeholder tokens (`[SECRET_1]`, `[PERSON_1]`, `[EMAIL_1]`, etc.) leave your browser.
