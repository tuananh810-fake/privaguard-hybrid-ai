import { initializeApp, type FirebaseApp } from 'firebase/app';
import { getToken, initializeAppCheck, ReCaptchaEnterpriseProvider, type AppCheck } from 'firebase/app-check';
import { getAI, GoogleAIBackend, type AI } from 'firebase/ai';

export const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || 'AIzaSyAvwsoI0zTybrE4qM-tN8cJX2RAH7o_ZCA',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || 'buildhybridai-tuananh.firebaseapp.com',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || 'buildhybridai-tuananh',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || 'buildhybridai-tuananh.firebasestorage.app',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '442185224473',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || '1:442185224473:web:4b62b10b0d4a109eb17588',
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID || 'G-S3ECNB4LZT',
};

const RECAPTCHA_SITE_KEY =
  import.meta.env.VITE_RECAPTCHA_SITE_KEY || '6Ldl-DQuAAAAAHzZNv-m4KHk_gX5xiSYk1wNQkT3';

let cachedApp: FirebaseApp | null = null;
let cachedAppCheck: AppCheck | null = null;
let cachedAi: AI | null = null;
let appCheckPrewarmed = false;

/**
 * Lazily initializes the Firebase App instance on demand (0 top-level side effects at module load).
 */
export function getFirebaseApp(): FirebaseApp {
  if (!cachedApp) {
    cachedApp = initializeApp(firebaseConfig);
  }
  return cachedApp;
}

/**
 * Lazily initializes Firebase App Check (reCAPTCHA Enterprise) ONLY when cloud features are invoked.
 * Never called in strict On-Device mode so zero reCAPTCHA scripts or network requests are emitted.
 */
export function getFirebaseAppCheck(): AppCheck {
  if (!cachedAppCheck) {
    if (
      typeof window !== 'undefined' &&
      (location.hostname === 'localhost' || location.hostname === '127.0.0.1')
    ) {
      const savedDebug = localStorage.getItem('privaguard_appcheck_debug');
      const envDebug = import.meta.env.VITE_APPCHECK_DEBUG_TOKEN;
      if (envDebug) {
        (self as unknown as Record<string, unknown>).FIREBASE_APPCHECK_DEBUG_TOKEN = envDebug;
      } else if (savedDebug) {
        (self as unknown as Record<string, unknown>).FIREBASE_APPCHECK_DEBUG_TOKEN = savedDebug;
      } else {
        (self as unknown as Record<string, unknown>).FIREBASE_APPCHECK_DEBUG_TOKEN = true;
      }
    }
    cachedAppCheck = initializeAppCheck(getFirebaseApp(), {
      provider: new ReCaptchaEnterpriseProvider(RECAPTCHA_SITE_KEY),
      isTokenAutoRefreshEnabled: true,
    });
  }
  return cachedAppCheck;
}

/**
 * Lazily returns the Firebase AI Logic instance.
 * When `ensureAppCheck` is true (default for cloud calls), ensures App Check is active first;
 * pass `{ ensureAppCheck: false }` for strictly local `ONLY_ON_DEVICE` Gemini Nano sessions.
 */
export function getFirebaseAI(options: { ensureAppCheck?: boolean } = {}): AI {
  const { ensureAppCheck = true } = options;
  if (ensureAppCheck) {
    getFirebaseAppCheck();
  }
  if (!cachedAi) {
    cachedAi = getAI(getFirebaseApp(), { backend: new GoogleAIBackend() });
  }
  return cachedAi;
}

/**
 * Silently warms the reCAPTCHA Enterprise App Check token during browser idle time in Hybrid mode
 * so the user's first "Analyze safely" click skips the 1-2s cold token handshake.
 */
export function prewarmAppCheck(): void {
  if (appCheckPrewarmed || typeof window === 'undefined') return;
  appCheckPrewarmed = true;
  getToken(getFirebaseAppCheck(), false).catch(() => {
    // Allow retry if offline at boot
    appCheckPrewarmed = false;
  });
}

export interface RemoteSettings {
  defaultInferenceMode: string;
  cloudModel: string;
  systemPromptStyle: string;
  loadedFromServer: boolean;
}

const DEFAULT_CLOUD_MODEL = 'gemini-3.6-flash';

function normalizeCloudModel(raw: string): string {
  const model = raw.trim();
  if (!model || /^gemini-(1\.|2\.0|2\.5)/i.test(model)) {
    return DEFAULT_CLOUD_MODEL;
  }
  return model;
}

export async function loadRemoteSettings(): Promise<RemoteSettings> {
  try {
    const { getRemoteConfig, fetchAndActivate, getString } = await import('firebase/remote-config');
    const remoteConfig = getRemoteConfig(getFirebaseApp());
    remoteConfig.settings.minimumFetchIntervalMillis = 60_000;
    remoteConfig.defaultConfig = {
      default_inference_mode: 'PREFER_ON_DEVICE',
      cloud_model: DEFAULT_CLOUD_MODEL,
      system_prompt_style: 'concise_executive',
    };
    const activated = await fetchAndActivate(remoteConfig);
    return {
      defaultInferenceMode: getString(remoteConfig, 'default_inference_mode') || 'PREFER_ON_DEVICE',
      cloudModel: normalizeCloudModel(getString(remoteConfig, 'cloud_model')),
      systemPromptStyle: getString(remoteConfig, 'system_prompt_style') || 'concise_executive',
      loadedFromServer: activated,
    };
  } catch {
    return {
      defaultInferenceMode: 'PREFER_ON_DEVICE',
      cloudModel: DEFAULT_CLOUD_MODEL,
      systemPromptStyle: 'concise_executive',
      loadedFromServer: false,
    };
  }
}
