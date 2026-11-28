import { safeSendMessage } from './runtimeBridge';

interface PopupSettings {
  enabled: boolean;
  smartContextGuard: boolean;
  shieldedCount: number;
}

const DEFAULT_POPUP_SETTINGS: PopupSettings = {
  enabled: true,
  smartContextGuard: true,
  shieldedCount: 0,
};

const dotEl = document.getElementById('status-dot') as HTMLSpanElement | null;
const nanoBadgeEl = document.getElementById('nano-badge') as HTMLSpanElement | null;
const enabledEl = document.getElementById('toggle-enabled') as HTMLInputElement | null;
const smartEl = document.getElementById('toggle-smart') as HTMLInputElement | null;
const countEl = document.getElementById('shielded-count') as HTMLSpanElement | null;

function applySettings(s: PopupSettings) {
  if (enabledEl) enabledEl.checked = s.enabled;
  if (smartEl) smartEl.checked = s.smartContextGuard;
  if (countEl) countEl.textContent = String(s.shieldedCount);
  if (dotEl) {
    dotEl.className = s.enabled ? 'dot' : 'dot off';
  }
}

async function readLocalSettings(): Promise<PopupSettings> {
  try {
    const stored = await chrome.storage.local.get(['privaguard_settings']);
    const saved = stored?.privaguard_settings as Partial<PopupSettings> | undefined;
    return {
      enabled: typeof saved?.enabled === 'boolean' ? saved.enabled : DEFAULT_POPUP_SETTINGS.enabled,
      smartContextGuard:
        typeof saved?.smartContextGuard === 'boolean'
          ? saved.smartContextGuard
          : DEFAULT_POPUP_SETTINGS.smartContextGuard,
      shieldedCount: typeof saved?.shieldedCount === 'number' ? saved.shieldedCount : 0,
    };
  } catch {
    return { ...DEFAULT_POPUP_SETTINGS };
  }
}

async function writeLocalSettingsPatch(patch: Partial<PopupSettings>): Promise<PopupSettings> {
  const cur = await readLocalSettings();
  const next: PopupSettings = { ...cur, ...patch };
  try {
    await chrome.storage.local.set({ privaguard_settings: next });
  } catch {
    // ignore storage errors
  }
  return next;
}

function init() {
  // Instant storage read (< 1ms, never wakes SW or risks channel-closed error)
  void readLocalSettings().then(applySettings);

  void safeSendMessage<{ ok?: boolean; nano?: { available: boolean; status: string } }>(
    { type: 'CHECK_NANO' },
    4_000
  ).then((res) => {
    if (!nanoBadgeEl) return;
    if (res.ok && res.data?.ok && res.data.nano?.available) {
      nanoBadgeEl.textContent = 'Gemini Nano Ready';
      nanoBadgeEl.className = 'badge ready';
    } else {
      nanoBadgeEl.textContent = 'Regex + Context Guard';
      nanoBadgeEl.className = 'badge';
    }
  });

  enabledEl?.addEventListener('change', () => {
    void writeLocalSettingsPatch({ enabled: enabledEl.checked }).then(applySettings);
  });

  smartEl?.addEventListener('change', () => {
    void writeLocalSettingsPatch({ smartContextGuard: smartEl.checked }).then(applySettings);
  });
}

init();
