# PrivaGuard AI (v8.6) — #BuildHybridAI 2026 Submission

> **Safe-Document-First Hybrid AI Studio — sanitize confidential files locally in milliseconds, export in your exact format, and run Cloud AI with 0 detected raw PII leaving your browser.**

**Live Demo:** https://buildhybridai-tuananh.web.app  
**Demo Video (2:49, 1080p):** https://youtu.be/SXY5sqI5Gc0  
**Source Code:** https://github.com/tuananh810-fake/privaguard-hybrid-ai

---

## Inspiration
Engineers, clinicians, lawyers, HR teams, and students want frontier cloud AI on NDAs, spreadsheets, rosters, medical notes, and incident logs — yet pasting raw API keys, national IDs (CCCD/SSN), bank accounts, or client names into a cloud LLM violates SOC2, GDPR, HIPAA, and company security policies. Meanwhile, naive regex redactors either **leak** real-world bilingual PII (unaccented Vietnamese names, short-name aliases, JSON numeric IDs, Excel formula results & sheet tab names) or **over-redact** useful analytical data (contract deadlines, tuition/salary totals, Cisco networking lab IPs).

### Why Neither Cloud-Only Nor On-Device-Only Works

| Approach | Raw Secrets Privacy | Complex Audit Reasoning | Offline Availability |
|---|---|---|---|
| **Cloud-only** | Raw PII & secrets must leave the browser first | High (frontier cloud models) | None |
| **On-device-only** | Private (stays in browser) | Limited for deep multi-framework JSON audits | Full |
| **PrivaGuard Hybrid (`v8.6`)** | **0 detected PII sent to cloud** (Tier 0/1/1.5 Context Guard + schema-aware tables + silent on-device Nano + alias linking) | **Frontier Cloud Gemini** streaming typed JSON Risk Cards over safe `[TOKEN_N]` tokens + local RAM re-hydration | **Full** — true zero-network **`On-Device`** mode (lazy Firebase, 0 external requests) + PWA SW `privaguard-shell-v8.6.0` + `ONLY_ON_DEVICE` Gemini Nano |

---

## What it does
PrivaGuard AI is a fast, zero-bloat **Safe-Document-First Redaction Studio** where dropping any file immediately shows a side-by-side **`Source ↔ Safe Output`** preview ready for 1-click export or optional Hybrid AI risk auditing:

1. **Precision Context-Aware Sensitivity Engine (`src/services/pii/*`, `sensitivityEngine.ts`):**
   - **Tier 0 (< 0.1 ms):** Luhn checksum (16-digit PAN + 15-digit AMEX), Shannon entropy, sandbox test cards, RFC 5737/2606/6761 IPs/emails, NANP-555 phones, and placeholder secret stems.
   - **Tier 1 (Fail-Closed Multi-Occurrence Scorer):** Inspects every occurrence window of an entity (fail-closed if any occurrence sits in a production/breach block, while keeping Cisco/lab/tutorial examples intact) and warns on indirect **Quasi-Identifier clusters** (`k-anonymity` re-identification risk).
   - **Tier 1.5 (Bilingual VI + EN & Coreference Alias Linking):** Masks Anthropic/OpenAI/GitHub PAT/Stripe webhook/SendGrid/HuggingFace/Telegram/`.env` secrets, accented & unaccented Vietnamese names (`Nguyễn Thái An`, `Nguyen Van An`, `TRAN THI THU HA`), VN bank accounts, 15-char BHYT, license plates, student/employee IDs, DOBs, and street addresses — while guarding tuition/salary numbers and contract/deadline dates from false redaction. Automatically links short-name aliases (`"anh Tuấn Anh"`, `"Ms. Jenkins"`) and derived handles (`@tuananh98`) to prevent cross-paragraph leakage.
   - **Tier 2 (Silent On-Device Gemini Nano `ONLY_ON_DEVICE`):** Runs in the background with **Head + Tail sampling** (preserving both Page 1 headers and final-page signature blocks) and verbatim anti-hallucination filtering.
2. **Smart Protection Profiles & Output Mask Styles (`ProtectionDrawer.tsx`):**
   - **`Standard`** (AI work: hides PII/secrets while preserving analytical dates & financial totals), **`Strict share`** (public release: hides salaries, bid/deal amounts & all PII), and **`Dev logs`** (debug mode: hides keys, tokens, emails & public IPs).
   - Switch between **`[TOKEN_1]`** (AI continuity + click-to-peek) and **`██████`** (solid blackout across Text, PDF, DOCX, XLSX, CSV, and JSON), plus 1-line **`+ Hide`** custom word redaction and searchable local RAM Vault.
3. **Schema-Aware & Format-Preserving Redaction (100% in Browser RAM):**
   - **Native Excel (`.xlsx`, zero extra deps) & CSV:** Header-driven column classification (`Full Name`, `Ngày sinh`, `Lương`, `Ngày ký`) + in-place OpenXML redaction of `sharedStrings.xml`, numeric cells upgraded to `t="inlineStr"`, cached formula strings (`t="str"`), comments, **sheet tab names** & **`<definedNames>`** (`xl/workbook.xml`), **PivotTable caches** (`xl/pivotCache/*`), **inline chart labels** (`xl/charts/chart*.xml`), and scrubbed `core.xml`/`app.xml`.
   - **JSON:** Syntax-safe AST redaction covering strings, **object keys**, and **numeric PII** (`studentId`, `phone`, `cccd`).
   - **PDF & DOCX:** Single-parse `DocumentSession` RAM cache, shared `blob:` page renders, proportional glyph-width redaction boxes, manual `"Cover area"` drawing, full multi-page PDF export up to 120 pages (seamless beyond the fast 25-page preview), scanned-PDF warnings, 0 hidden text layer on redacted PDF pages, and in-place DOCX run-merging across `document`, `header*`, `footer*`, `footnotes`, `endnotes`, and `comments.xml`.
   - **Auto-OCR Image Redaction:** Client-side `tesseract.js` (`eng+vie`) powered by full Tier 1.5 Context Guard (masks names, DOBs, addresses, CCCDs, phones, and emails) with 1-click **`Download safe PNG`**.
4. **2-Mode Hybrid Privacy Switch (`Hybrid | On-Device`) & Optional AI Risk Check:**
   - **`Hybrid`** runs local redaction + background Nano + streaming Cloud Gemini Risk Cards over safe tokens with click-to-peek RAM re-hydration, follow-up Q&A, and anonymized Firestore snapshots.
   - **`On-Device`** lazily defers ALL Firebase SDK initialization (`App`, `App Check`, `Remote Config`, `Firestore`, `AI`) so reloading in `On-Device` mode emits **0 external network requests** and runs strictly offline via PWA + Chrome Gemini Nano.

---

## How we built it
- **Web App & PWA:** React 19, TypeScript 7, Vite 8, Tailwind CSS v4, Notion Light/Dark `--n-*` design tokens, modular hooks & service architecture (`src/services/pii/*`, `src/hooks/*`, `src/components/output/*`), hardened Firebase Hosting headers, and PWA Service Worker `privaguard-shell-v8.6.0`.
- **Hybrid AI & Firebase:** Firebase 13 (`firebase/ai`, strictly lazy-loaded via `src/firebase.ts` & `hybridAI.ts`), **Firebase Remote Config**, **Firebase App Check (reCAPTCHA Enterprise)**, **Cloud Firestore** (owner-scoped `firestore.rules` with `hasOnlyAllowedFields`), and **Firebase Anonymous Auth**.
- **Extreme Bundle Discipline:** Initial `index.js` is **`37.78 kB` gzip** (well under the `55 kB` budget) with `firebase`, `hybridAI`, `AiCheckView`, `ProtectionDrawer`, `xlsxRedactor`, `fileRedactor`, `richPdfRenderer`, `DocumentPreviewPane`, `pdfjs-dist`, `pdf-lib`, `mammoth`, `jszip`, `tesseract.js`, and `firestore` all strictly code-split and loaded only on user intent.

---

## Accomplishments that we're proud of
- **55 / 55 Automated Unit Tests Passing (`npm test`, `2.45 s`):** Covers fail-closed multi-occurrence context windows, unaccented VI names, coreference/alias propagation, quasi-identifier warnings, Smart Profiles & blackout export, schema-aware CSV/XLSX/JSON (keys, numeric PII, formulas, sheet tab names, `<definedNames>`, `pivotCache`, `xl/charts/*`), DOCX, full > 25-page PDF export + manual boxes, Auto-OCR Tier 1.5, Head+Tail Nano sampling, zero-network lazy Firebase purity, prompt-injection defense, and MV3 Chrome Extension build.
- **100.0% Regex PII Accuracy (`npm run eval`):** **45 / 45 TP**, **0 FP**, **0 FN** across 52 EN+VI samples with **11 / 11 decoy traps rejected**.
- **100.0% Context-Aware Accuracy (`npm run eval:context`):** **42 / 42 Context Accuracy · 41 / 41 Secret Recall · 48 / 48 Benign/Lab Preserved** at **`0.092 ms/doc`**.
- **Ultra-Fast Local Vault (`npm run stress`):** **1,000 concurrent documents** (5,000 secrets) shielded & re-hydrated in **95 ms (`0.095 ms/doc`)**, **0 leaks, 0 mismatches**.
- **Production Polish:** **`37.78 kB` gzip** initial JS, Lighthouse **100 / 100 / 100**, **CLS `0.00`**, and zero extra npm dependencies added for native `.xlsx` or rich PDF rendering.

---

## What's next
- **Daily Browser Extension:** Bring the same pure TypeScript redaction core inline into ChatGPT, Gemini, and Claude tabs so users can shield prompts and uploads every day without switching web apps.
- **Custom Enterprise & Regional Policy Packs:** Distribute tailored compliance rules (HIPAA, regional privacy regulations) dynamically via Firebase Remote Config without redeploying.
- **WebGPU/ONNX Local NER & Batch Queue:** Optional on-device entity discovery for browsers without Chrome's built-in Prompt API, plus multi-file batch local redaction.
