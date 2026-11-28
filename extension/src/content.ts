import {
  DEFAULT_CATEGORY_FILTER,
  type CategoryFilter,
  type PiiCategory,
  type TaggedSensitiveTerm,
  type VaultEntry,
} from '../../src/services/piiVault';
import {
  analyzeWithContextGuard,
  type ClassifiedEntity,
  type ContextGuardAnalysis,
} from '../../src/services/sensitivityEngine';
import {
  hasTokensInReplies,
  isPromptEditor,
  readEditorText,
  resolveEditor,
  setRepliesRevealState,
  writeEditorText,
  type EditableTarget,
} from './editorAdapter';
import {
  bypassedEvents,
  bypassedInputs,
  dispatchFileToHost,
  downloadBlobFile,
  isSupportedInterceptFile,
  sanitizeInterceptedFile,
  type PendingFileIntercept,
} from './fileInterceptor';
import { clearShieldBar, renderShieldBar, type ShieldBarCallbacks } from './shieldBar';
import { safeNotify, safeSendMessage } from './runtimeBridge';

interface ExtensionSettings {
  enabled: boolean;
  smartContextGuard: boolean;
  shieldedCount: number;
}

let settings: ExtensionSettings = { enabled: true, smartContextGuard: true, shieldedCount: 0 };
let nanoAvailable = false;
let activeEditor: EditableTarget | null = null;
let lastRawBeforeMask: string | null = null;
let lastAnalysis: ContextGuardAnalysis | null = null;
let activeCategories: CategoryFilter = { ...DEFAULT_CATEGORY_FILTER };
let nanoTerms: TaggedSensitiveTerm[] = [];
let nanoScanning = false;
let dismissedSignature = '';
let pendingFile: PendingFileIntercept | null = null;
let debounceTimer: number | null = null;
let replyScanTimer: number | null = null;
let observerAttached = false;
let lastScannedText = '';
let lastRenderKey = '';

// Strictly RAM-only tab vault (cleared on reload/unload, never persisted)
const ramVault = new Map<string, VaultEntry>();
let repliesRevealed = false;
let cachedHasReplyTokens = false;

function ensureReplyObserverAttached(): void {
  if (observerAttached || ramVault.size === 0 || !document.body) return;
  observerAttached = true;
  replyObserver.observe(document.body, { childList: true, subtree: true });
}

function render(force = false): void {
  const hasReplyTokens =
    ramVault.size > 0 && !pendingFile && !lastAnalysis
      ? cachedHasReplyTokens || hasTokensInReplies(ramVault)
      : false;
  cachedHasReplyTokens = hasReplyTokens;

  const renderKey = [
    settings.enabled ? '1' : '0',
    pendingFile
      ? `f:${pendingFile.originalFile.name}:${pendingFile.processing ? 1 : 0}:${pendingFile.errorMsg || ''}:${pendingFile.analysis?.contextKind || ''}`
      : 'nof',
    lastAnalysis
      ? `a:${lastAnalysis.contextKind}:${lastAnalysis.maskedByDefault.length}:${lastAnalysis.keptSafeByContext.length}`
      : 'noa',
    Object.entries(activeCategories)
      .filter(([, v]) => v === false)
      .map(([k]) => k)
      .join(','),
    nanoAvailable ? 'n1' : 'n0',
    nanoScanning ? 'ns1' : 'ns0',
    ramVault.size,
    lastRawBeforeMask !== null ? 'u1' : 'u0',
    hasReplyTokens ? 'rt1' : 'rt0',
    repliesRevealed ? 'rr1' : 'rr0',
    dismissedSignature,
  ].join('|');

  if (!force && renderKey === lastRenderKey) return;
  lastRenderKey = renderKey;

  renderShieldBar(
    {
      enabled: settings.enabled,
      pendingFile,
      lastAnalysis,
      activeCategories,
      nanoAvailable,
      nanoScanning,
      ramVaultSize: ramVault.size,
      canUndoMask: lastRawBeforeMask !== null,
      hasReplyTokens,
      repliesRevealed,
      dismissedSignature,
    },
    callbacks
  );
}

function runScanNow(editor: EditableTarget, force = false): void {
  if (!settings.enabled) {
    lastRenderKey = '';
    clearShieldBar();
    return;
  }
  const text = readEditorText(editor);
  if (!force && text === lastScannedText) return;
  lastScannedText = text;

  if (!text.trim()) {
    lastAnalysis = null;
    render();
    return;
  }
  const analysis = analyzeWithContextGuard(text, {
    extraSensitiveTerms: nanoTerms,
    enabledCategories: activeCategories,
    smartContextGuard: settings.smartContextGuard,
  });
  if (analysis.contextKind === 'CLEAN') {
    lastAnalysis = null;
  } else {
    lastAnalysis = analysis;
    lastRawBeforeMask = null;
  }
  render();
}

function scheduleScan(editor: EditableTarget, delayMs: number): void {
  activeEditor = editor;
  if (debounceTimer !== null) window.clearTimeout(debounceTimer);
  debounceTimer = window.setTimeout(() => {
    debounceTimer = null;
    runScanNow(editor);
  }, delayMs);
}

const callbacks: ShieldBarCallbacks = {
  onCancelFile() {
    if (!pendingFile?.autoAttached && pendingFile?.sourceKind === 'input' && pendingFile.inputEl) {
      pendingFile.inputEl.value = '';
    }
    pendingFile = null;
    render(true);
  },
  onSendOriginalFile() {
    if (!pendingFile) return;
    const cur = pendingFile;
    pendingFile = null;
    render();
    dispatchFileToHost(cur.originalFile, cur);
  },
  onSendSanitizedFile() {
    if (!pendingFile?.sanitizedFile || !pendingFile.analysis) return;
    const cur = pendingFile;
    const safeFile = cur.sanitizedFile!;
    const activeVault = cur.analysis!.activeVault;
    for (const entry of activeVault) ramVault.set(entry.token, entry);
    cachedHasReplyTokens = false;
    ensureReplyObserverAttached();
    safeNotify({ type: 'INCREMENT_SHIELDED', delta: activeVault.length });
    pendingFile = null;
    render();
    dispatchFileToHost(safeFile, cur);
  },
  onDownloadSanitizedFile() {
    if (pendingFile?.sanitizedFile) downloadBlobFile(pendingFile.sanitizedFile);
  },
  onUndoMask() {
    if (!activeEditor || lastRawBeforeMask === null) return;
    writeEditorText(activeEditor, lastRawBeforeMask);
    lastRawBeforeMask = null;
    lastScannedText = '';
    scheduleScan(activeEditor, 0);
  },
  onToggleRevealReplies() {
    repliesRevealed = setRepliesRevealState(ramVault, !repliesRevealed);
    render();
  },
  onClosePostMask() {
    lastRawBeforeMask = null;
    clearShieldBar();
  },
  onToggleCategory(cat: PiiCategory) {
    activeCategories = { ...activeCategories, [cat]: activeCategories[cat] === false };
    if (activeEditor) runScanNow(activeEditor, true);
  },
  onMaskEditor(strictAll: boolean) {
    if (!activeEditor) return;
    const raw = readEditorText(activeEditor);
    if (!raw.trim()) return;
    const analysis = analyzeWithContextGuard(raw, {
      extraSensitiveTerms: nanoTerms,
      enabledCategories: activeCategories,
      smartContextGuard: !strictAll && settings.smartContextGuard,
    });
    if (analysis.activeVault.length === 0) return;

    lastRawBeforeMask = raw;
    for (const entry of analysis.activeVault) ramVault.set(entry.token, entry);
    cachedHasReplyTokens = false;
    ensureReplyObserverAttached();
    writeEditorText(activeEditor, analysis.redactedText);
    lastScannedText = analysis.redactedText;
    lastAnalysis = null;
    dismissedSignature = '';
    safeNotify({ type: 'INCREMENT_SHIELDED', delta: analysis.activeVault.length });
    render();
  },
  onTriggerNanoScan() {
    if (!activeEditor || nanoScanning) return;
    const raw = readEditorText(activeEditor);
    if (!raw.trim()) return;
    nanoScanning = true;
    render();

    const alreadyMasked = lastAnalysis ? lastAnalysis.entities.map((e) => e.original) : [];
    const entities = lastAnalysis ? lastAnalysis.entities : [];
    void safeSendMessage<{
      ok?: boolean;
      discovered?: Array<{ text: string; type: PiiCategory }>;
      adjudicated?: ClassifiedEntity[];
    }>({ type: 'NANO_SCAN', rawText: raw, alreadyMasked, entities }, 18_000).then((msg) => {
      nanoScanning = false;
      const resp = msg.data;
      if (msg.ok && resp?.ok && Array.isArray(resp.discovered) && resp.discovered.length > 0) {
        const existing = new Set(nanoTerms.map((t) => t.text.toLowerCase()));
        for (const d of resp.discovered) {
          if (!existing.has(d.text.toLowerCase())) {
            nanoTerms.push({ text: d.text, source: 'nano', category: d.type });
            existing.add(d.text.toLowerCase());
          }
        }
      }
      if (activeEditor) runScanNow(activeEditor, true);
      else render();
    });
  },
  onDismissAnalysis(sig: string) {
    dismissedSignature = sig;
    clearShieldBar();
  },
};

function startFileIntercept(file: File, sourceKind: 'input' | 'drop', inputEl: HTMLInputElement | null, dropTarget: EventTarget | null) {
  const nextPending: PendingFileIntercept = {
    originalFile: file,
    sanitizedFile: null,
    analysis: null,
    formatPreserved: true,
    metadataStripped: false,
    processing: true,
    processingMs: null,
    autoAttached: false,
    isImage: false,
    errorMsg: null,
    sourceKind,
    inputEl,
    dropTarget,
  };
  pendingFile = nextPending;
  render();
  void sanitizeInterceptedFile(
    nextPending,
    settings.smartContextGuard,
    () => {
      // Auto-attach sanitized (or clean original) file directly into the AI chat as soon as redaction completes!
      if (!nextPending.processing && !nextPending.errorMsg && !nextPending.isImage && nextPending.analysis && !nextPending.autoAttached) {
        nextPending.autoAttached = true;
        const { contextKind, activeVault } = nextPending.analysis;
        if (contextKind === 'CLEAN' || contextKind === 'EDUCATIONAL_SYNTHETIC') {
          dispatchFileToHost(nextPending.originalFile, nextPending);
        } else if (nextPending.sanitizedFile) {
          for (const entry of activeVault) ramVault.set(entry.token, entry);
          cachedHasReplyTokens = false;
          ensureReplyObserverAttached();
          safeNotify({ type: 'INCREMENT_SHIELDED', delta: activeVault.length });
          dispatchFileToHost(nextPending.sanitizedFile, nextPending);
        }
      }
      render(true);
    },
    () => {
      pendingFile = null;
      render();
      dispatchFileToHost(nextPending.originalFile, nextPending);
    }
  );
}

document.addEventListener(
  'paste',
  (e) => {
    if (!isPromptEditor(e.target)) return;
    const editor = resolveEditor(e.target);
    if (editor) {
      dismissedSignature = '';
      lastScannedText = '';
      scheduleScan(editor, 16);
    }
  },
  true
);

document.addEventListener(
  'input',
  (e) => {
    if (bypassedEvents.has(e) || !isPromptEditor(e.target)) return;
    const editor = resolveEditor(e.target);
    if (editor) scheduleScan(editor, 280);
  },
  true
);

document.addEventListener(
  'change',
  (e) => {
    if (!settings.enabled || bypassedEvents.has(e)) return;
    const target = e.target;
    if (!(target instanceof HTMLInputElement) || target.type !== 'file' || bypassedInputs.has(target)) return;
    const file = target.files?.[0];
    if (!file || !isSupportedInterceptFile(file)) return;

    e.preventDefault();
    e.stopImmediatePropagation();
    startFileIntercept(file, 'input', target, null);
  },
  true
);

document.addEventListener(
  'drop',
  (e) => {
    if (!settings.enabled || bypassedEvents.has(e)) return;
    const file = e.dataTransfer?.files?.[0];
    if (!file || !isSupportedInterceptFile(file)) return;

    e.preventDefault();
    e.stopImmediatePropagation();
    startFileIntercept(file, 'drop', null, e.target);
  },
  true
);

// Only attached lazily once ramVault has shielded tokens, and throttled to 450ms
// so streaming replies on Gemini/ChatGPT never trigger DOM thrashing.
const replyObserver = new MutationObserver(() => {
  if (ramVault.size === 0 || lastAnalysis || pendingFile || repliesRevealed || cachedHasReplyTokens) {
    return;
  }
  if (replyScanTimer !== null) return;
  replyScanTimer = window.setTimeout(() => {
    replyScanTimer = null;
    if (ramVault.size > 0 && !lastAnalysis && !pendingFile && !repliesRevealed && hasTokensInReplies(ramVault)) {
      cachedHasReplyTokens = true;
      render();
    }
  }, 450);
});

// Read settings straight from chrome.storage.local (zero Service Worker wake-up on tab load)
try {
  void chrome.storage.local
    .get(['privaguard_settings'])
    .then((stored) => {
      const saved = stored?.privaguard_settings as Partial<ExtensionSettings> | undefined;
      if (saved) {
        settings = {
          enabled: typeof saved.enabled === 'boolean' ? saved.enabled : true,
          smartContextGuard: typeof saved.smartContextGuard === 'boolean' ? saved.smartContextGuard : true,
          shieldedCount: typeof saved.shieldedCount === 'number' ? saved.shieldedCount : 0,
        };
      }
    })
    .catch(() => {});

  // Lazily check Nano availability while user is idle
  const warmup = () => {
    void safeSendMessage<{ ok?: boolean; nano?: { available: boolean } }>(
      { type: 'CHECK_NANO' },
      5_000
    ).then((res) => {
      if (res.ok && res.data?.ok) {
        nanoAvailable = Boolean(res.data.nano?.available);
      }
    });
  };
  const idleWin = window as unknown as {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  };
  if (typeof idleWin.requestIdleCallback === 'function') {
    idleWin.requestIdleCallback(warmup, { timeout: 2000 });
  } else {
    window.setTimeout(warmup, 1200);
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.privaguard_settings?.newValue) {
      settings = changes.privaguard_settings.newValue as ExtensionSettings;
      if (!settings.enabled) {
        lastRenderKey = '';
        clearShieldBar();
      } else if (activeEditor) {
        runScanNow(activeEditor, true);
      }
    }
  });
} catch {
  // ignore outside extension context
}
