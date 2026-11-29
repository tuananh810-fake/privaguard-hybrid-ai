# PrivaGuard AI (v8.6)

> **Safe-Document-First Hybrid AI Studio — sanitize confidential files locally in milliseconds, export in your exact format, and optionally run Cloud AI with 0 detected raw PII leaving your browser.**

![PrivaGuard AI Demo Walkthrough](docs/privaguard-demo.gif)

[![Live Demo](https://img.shields.io/badge/Live%20Demo-Firebase%20Hosting-0F7B6C?style=flat-square)](https://buildhybridai-tuananh.web.app)
[![Demo Video](https://img.shields.io/badge/Demo%20Video-YouTube%20(2%3A49)-FF0000?style=flat-square&logo=youtube&logoColor=white)](https://youtu.be/SXY5sqI5Gc0)
[![Built for](https://img.shields.io/badge/Hackathon-%23BuildHybridAI%202026-37352F?style=flat-square)](https://buildhybridai.devpost.com/)
[![Firebase AI Logic](https://img.shields.io/badge/Firebase%20AI%20Logic-Hybrid%20Nano%20%2B%20Gemini%20Flash-DD2C00?style=flat-square)](https://firebase.google.com/docs/ai-logic)
[![Tests](https://img.shields.io/badge/Unit%20Tests-55%2F55%20PASS-0F7B6C?style=flat-square)](#benchmarks--verification)
[![Context Eval](https://img.shields.io/badge/Context%20Eval-42%2F42%20(100%25)-0F7B6C?style=flat-square)](#benchmarks--verification)

**Live App:** https://buildhybridai-tuananh.web.app · **Demo Video (2:49):** https://youtu.be/SXY5sqI5Gc0 · **User Guide:** [docs/USER_GUIDE.md](docs/USER_GUIDE.md) · **Devpost Pack:** [DEVPOST_SUBMISSION.md](DEVPOST_SUBMISSION.md)

---

## Why Neither Cloud-Only Nor On-Device-Only Works

| Architecture | Privacy on Confidential Docs | Reasoning Depth (SOC2/GDPR/OWASP) | Works Offline? |
|---|---|---|---|
| **Cloud-only** | Fails — raw API keys, CCCD/SSN, client names, bank accounts, and addresses must leave the browser first | Strong frontier structured audits | No |
| **On-device-only** | Safe — raw text stays local | Limited context & weaker multi-framework JSON audits | Yes |
| **PrivaGuard Hybrid (`v8.6`)** (`Local Shield + Nano` → `Cloud` reasoning on safe tokens) | **0 detected PII sent to cloud** — Tier 0/1/1.5 Context Guard + schema-aware tabular engine + silent on-device Gemini Nano (`ONLY_ON_DEVICE`) + alias linking shield locally in RAM | **Frontier Cloud Gemini** reasons over safe `[TOKEN_N]` placeholders (streaming JSON Risk Cards + follow-up Q&A) and re-hydrates locally in RAM | **Yes** — true zero-network **`On-Device`** mode (lazy Firebase, 0 external requests) + PWA app shell (`privaguard-shell-v8.6.0`) + `ONLY_ON_DEVICE` Gemini Nano |

---

## True Hybrid AI & Precision Redaction Architecture (`v8.6`)

Naive regex redactors either **leak** real-world bilingual PII (unaccented Vietnamese names, short-name aliases, JSON numeric IDs, Excel formula outputs, charts, definedNames & sheet tab names) or **over-redact** analytical data (contract dates, tuition/salary totals, Cisco lab IPs), ruining the document for both humans and AI.

PrivaGuard AI v8.6 solves both sides locally in browser RAM (`< 1 ms/doc` deterministic core + silent background Gemini Nano):

1. **Tier 0 — Cryptographic & Structural Validators (`src/services/pii/heuristics.ts`):** Luhn checksum (16-digit PAN + 15-digit AMEX), Shannon entropy, sandbox test cards, RFC 5737/2606/6761 IPs/emails, NANP-555 phones, and placeholder secret stems.
2. **Tier 1 — Fail-Closed Multi-Occurrence Context Guard (`src/services/pii/contextScorer.ts`):** Evaluates **every occurrence window** of an entity (fail-closed if any occurrence sits in an operational/breach context while keeping pure Cisco/lab/tutorial samples intact) and warns on indirect **Quasi-Identifier clusters** (k-anonymity re-identification risk).
3. **Tier 1.5 — Bilingual (VI + EN) Extractors & Coreference Linking (`src/services/pii/entityExtractors.ts`):**
   - Structured secrets: PEM keys, DB URIs, JWTs, OpenAI/Anthropic (`sk-ant-...`), GitHub PAT (`github_pat_...`), Stripe webhooks (`whsec_...`), SendGrid, HuggingFace, Telegram bot tokens, Basic Auth, URL query secrets, and `.env`/YAML/JSON secret values.
   - Real-world bilingual PII: Vietnamese Title-Case & ALL-CAPS names (both accented and unaccented like `Nguyen Van An`, `TRAN THI THU HA`), VN bank accounts, 15-char BHYT, VN license plates, CCCD/CMND/Passport/Tax IDs, Student/Employee IDs, DOBs, street addresses, and private orgs — with blast-radius guards that preserve tuition/salary numbers and contract/deadline dates.
   - **Alias / Coreference Propagation:** Links short-name mentions (`"anh Tuấn Anh"`, `"Ms. Jenkins"`) and derived handles (`@tuananh98`, `@sarah.jenkins`) from confirmed full names to prevent cross-paragraph linkage leaks.
4. **Tier 2 — Silent On-Device Gemini Nano (`InferenceMode.ONLY_ON_DEVICE`, `src/services/nanoEntityDiscovery.ts`):** Automatically discovers free-form `PERSON`, `ORG`, and `ADDRESS` entities using **Head + Tail sampling** (preserving Page 1 headers and final-page signature blocks), verbatim anti-hallucination filtering, and `AbortController` timeouts.
5. **Schema-Aware Tabular & Format-Preserving Redaction (`src/services/lightFileRedactor.ts`, `xlsxRedactor.ts`, `fileRedactor.ts`):**
   - **CSV & Excel (`.xlsx`, zero extra deps):** Header-driven column classification (`Full Name`, `Ngày sinh`, `Mã SV`, `Lương`, `Ngày ký`) + in-place OpenXML redaction across `sharedStrings.xml`, numeric/inline cells (`t="inlineStr"` upgrade), cached formula outputs (`t="str"`), worksheet comments, **sheet tab names** & **`<definedNames>`** (`xl/workbook.xml`), **PivotTable caches** (`xl/pivotCache/*`), **inline chart labels** (`xl/charts/chart*.xml`), and scrubbed `docProps/core.xml` + `app.xml`.
   - **JSON:** AST syntax-safe redaction covering string values, **object keys**, and **numeric PII** (`studentId`, `phone`, `cccd`).
   - **PDF & DOCX:** Single-parse `DocumentSession` RAM cache, proportional glyph-width redaction boxes, manual `"Cover area"` overlays, full multi-page PDF export up to 120 pages (seamless beyond the fast 25-page preview), scanned-PDF warnings, 0 hidden text layer on redacted PDF pages, and in-place DOCX run-merging across `document`, `header*`, `footer*`, `footnotes`, `endnotes`, and `comments.xml`.
   - **Images (Auto-OCR):** Client-side `tesseract.js` (`eng+vie`) powered by full Tier 1.5 Context Guard (masks Vietnamese names, DOBs, addresses, CCCDs, phones, and emails) with 1-click **`Download safe PNG`**.

```mermaid
flowchart LR
    A["Source Input<br/>Text · PDF · DOCX · XLSX · CSV · JSON · Image"] --> B["Single-Parse Local RAM Session<br/>pdfjs-dist · mammoth · jszip · tesseract.js"]
    B --> C["Tier 0 + Tier 1 + Tier 1.5 Context Guard<br/>Fail-Closed Windows · Schema Columns · Alias Linking<br/>Profiles: Standard | Strict | Dev Logs (< 1 ms)"]
    C --> D["Tier 2: On-Device Gemini Nano<br/>ONLY_ON_DEVICE · Head+Tail Sampling · Verbatim Filter"]
    D -->|"Raw values stay strictly in Browser RAM"| V[("RAM-only PII Vault<br/>Never serialized to Cloud")]
    D -->|"Instant Safe Output (Right Pane)<br/>[TOKEN_N] or ██████ Blackout"| E["1-Click Safe Export<br/>PDF · DOCX · XLSX · CSV · JSON · PNG"]
    D -->|"Optional AI Risk Check<br/>Sanitized Tokens Only"| F{"2-Mode Switch<br/>Hybrid | On-Device"}
    F -->|"On-Device (0 B network)"| G["Chrome Built-in<br/>Gemini Nano"]
    F -->|"Hybrid Cloud<br/>(App Check + Remote Config)"| H["Cloud Gemini<br/>Streaming JSON Risk Card"]
    G --> I["Local RAM Re-hydration & Follow-up Q&A"]
    H --> I
    V -.->|"Local Lookup Only"| I
    I --> J["Firestore Owner-Scoped<br/>Anonymized Snapshots"]
```

---

## What's New in v8.6 (Safe-Document-First Precision Studio)

- **True Zero-Network `On-Device` Mode:** Firebase App, App Check (reCAPTCHA Enterprise), Remote Config, Firestore, and AI Logic are strictly lazy-initialized on demand (`src/firebase.ts`). Booting or reloading in `On-Device` mode emits **0 external network requests** and shrinks the initial JS bundle to **`37.78 kB` gzip**.
- **Clean Safe-Document-First Workspace:** Side-by-side **`Source`** (left) ↔ **`Safe Output`** (right) with synchronized scrolling, shared `blob:` PDF page renders, full multi-page PDF export (up to 120 pages beyond the fast 25-page preview), 1-click **`Copy safe`** / **`Export safe file`** / **`Download safe PNG`**, and optional **`AI risk check`** tab.
- **Smart Protection Profiles & Output Mask Styles (`Rules` drawer):** **`Standard`** | **`Strict share`** | **`Dev logs`**, **`[TOKEN_1]`** vs **`██████`** blackout export across Text, PDF, DOCX, XLSX, CSV, and JSON, `+ Hide` custom word redaction, searchable RAM Vault, and a transparent local engine status indicator.
- **Complete Excel (`.xlsx`) OpenXML Scrubbing:** Redacts `sharedStrings`, numeric cells (`t="inlineStr"`), cached formulas + leaking `<f>`, comments, sheet tab names, `<definedNames>`, `pivotCache`, inline `xl/charts/chart*.xml` labels, and `docProps/core.xml` + `app.xml` with zero extra npm dependencies.
- **Honest Edge-Case Guardrails:** Automatic warnings for scanned image-only PDFs, > 25-page preview / > 120-page export caps, and indirect quasi-identifier re-identification risk.
- **MV3 Chrome Extension Companion (`extension/`):** Shares the pure TypeScript core (`piiVault`, `sensitivityEngine`, `lightFileRedactor`) and remains build-verified in CI.

---

## Live Interface Preview (`v8.6.0` — 1080p)

| Dual-Pane Safe-Document-First Studio (`Source ↔ Safe Output`) | Rules Drawer: Profiles, Blackout, RAM Vault & Engine Status |
|---|---|
| ![Dual-Pane Safe-Document-First Studio](docs/screenshots/01-local-diff-shield.png) | ![Protection Rules & RAM Vault Drawer](docs/screenshots/02-rules-profiles-vault.png) |

| Solid Blackout Export Mode (`██████`) | True Zero-Network `On-Device` Mode (`0` Cloud Requests) |
|---|---|
| ![Solid Blackout Mode](docs/screenshots/03-blackout-mode.png) | ![On-Device Zero-Network Mode](docs/screenshots/05-strict-offline-guard.png) |

---

## Detection Accuracy (Regex & Context-Aware Benchmarks)

### 1. Regex PII Benchmark (`npm run eval` — 52 synthetic EN+VI samples, 11 decoys)

| Category | TP | FP | FN | Precision | Recall | F1 |
|---|---:|---:|---:|---:|---:|---:|
| `EMAIL` | 8 | 0 | 0 | 100.0% | 100.0% | 100.0% |
| `PHONE` (VN + US) | 9 | 0 | 0 | 100.0% | 100.0% | 100.0% |
| `ID` (CCCD / CMND / SSN / MRN) | 8 | 0 | 0 | 100.0% | 100.0% | 100.0% |
| `CARD` (PAN / AMEX / IBAN) | 6 | 0 | 0 | 100.0% | 100.0% | 100.0% |
| `SECRET` (API keys / JWT / DB URI / PEM) | 7 | 0 | 0 | 100.0% | 100.0% | 100.0% |
| `IP` (IPv4 + port) | 7 | 0 | 0 | 100.0% | 100.0% | 100.0% |
| **OVERALL (Regex Layer)** | **45** | **0** | **0** | **100.0%** | **100.0%** | **100.0%** |

- **Decoy trap rejection:** **11 / 11 clean** (0 false positives on `v1.2.3.4`, `1.2.3.4-rc1`, `999.999.999.999`, order/invoice IDs, timestamps).

### 2. Multi-Domain Context Guard Benchmark (`npm run eval:context` — 42 EN+VI cases)

- **Document Context Accuracy:** **42 / 42 (100.0%)**
- **Real Secret / PII Recall:** **41 / 41 (100.0%)**
- **Benign / Lab Preservation:** **48 / 48 (100.0%)**
- **Throughput:** **75.6 ms / 1,000 docs (`0.076 ms/doc`)**

---

## Threat Model & Privacy Architecture

- **RAM-only vault isolation:** The token ↔ original mapping exists strictly in browser RAM (`React` state). It is never serialized into prompts, never written to `localStorage`, and never saved to Firestore.
- **Prompt injection resilience:** Even if an untrusted document instructs the model to exfiltrate secrets, the cloud model never receives raw values. Verified by automated unit test (`tests/privaguard.test.ts`).
- **Hallucinated token protection:** Unknown `[TYPE_N]` tokens invented by an LLM are preserved and flagged rather than corrupting re-hydrated text.
- **OCR & file transparency:** PDF, DOCX, XLSX, CSV, JSON, and `tesseract.js` (`eng+vie`) OCR run 100% locally in browser RAM.
- **Firebase & Hosting hardening:** Firebase SDKs are strictly lazy-loaded (`src/firebase.ts`) so `On-Device` mode emits **0 external requests**; App Check (reCAPTCHA Enterprise) protects Cloud AI in `Hybrid` mode; Firestore enforces Anonymous Auth + owner-scoped `firestore.rules` with `hasOnlyAllowedFields`; Firebase Hosting serves strict security headers and `Cache-Control: no-cache, must-revalidate` on `/`, `/index.html`, and `/sw.js`.
- **Known Limitations (Transparent Scope):** Embedded raster images inside `.docx` (`word/media/*`) and handwritten signatures on scanned PDFs are not auto-OCR'd inline (use the built-in `"Cover area"` tool on PDFs or upload images to the Auto-OCR redactor); browsers without Chrome's Prompt API fall back gracefully to the deterministic Tier 0/1/1.5 engine (explicitly indicated inside the `Rules` drawer).

---

## Benchmarks & Verification

| Verification Suite | Real Measured Result (`v8.6.0`) |
|---|---|
| **Unit Tests** (`npm test`) | **55 / 55 PASS** (`2.45 s`) — covers regex/Nano/manual vault, fail-closed multi-occurrence context windows, unaccented VI names, alias/coreference propagation, quasi-identifier risk warning, `Standard`/`Strict`/`Dev logs` profiles, `██████` blackout style, schema-aware CSV & JSON keys/numbers, native XLSX (`sharedStrings`, numeric `inlineStr`, cached formulas, sheet tab names, `<definedNames>`, `pivotCache`, `xl/charts/*`, `core.xml`), DOCX run-merging, full > 25-page PDF export + manual boxes, Auto-OCR Tier 1.5, Head+Tail Nano sampling, zero-network lazy Firebase purity, prompt-injection defense & Firestore payload clamping |
| **Regex Accuracy Eval** (`npm run eval`) | **45 / 45 (100.0% Precision / Recall / F1)** · **11 / 11 decoys clean** |
| **Context-Aware Eval** (`npm run eval:context`) | **42 / 42 (100.0%) Context · 41 / 41 Secret Recall · 48 / 48 Benign Preserved · `0.092 ms/doc`** |
| **Concurrency Stress Test** (`npm run stress`) | **1,000 docs in 95 ms (`0.095 ms/doc`)** · **5,000 secrets** · **0 leaks** · **0 mismatches** |
| **Bundle & Web Vitals** (`npm run build`) | Initial `index.js`: **`37.78 kB` gzip** (well below `55 kB` budget) · `firebase`, `hybridAI`, `AiCheckView`, `ProtectionDrawer`, `xlsxRedactor`, `fileRedactor`, `DocumentPreviewPane`, `pdfjs-dist`, `pdf-lib`, `mammoth`, `jszip`, `tesseract.js`, `firestore` all strictly lazy-loaded · Lighthouse **100 / 100 / 100** · **CLS `0.00`** · PWA SW `privaguard-shell-v8.6.0` |
| **Chrome Extension (MV3)** (`npm run build:extension`) | Clean MV3 bundle (`extension/dist`) sharing the exact pure TypeScript privacy core |

---

## Local Setup & Deploy

```bash
npm install
npm run dev
```

Run the full verification suite in one command:

```bash
npm run verify
```

Deploy to Firebase Hosting:

```bash
npx firebase-tools deploy --only hosting --project buildhybridai-tuananh
```
