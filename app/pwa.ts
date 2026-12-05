export type PwaState = {
  standalone: boolean;
  canInstall: boolean;
  showIosInstallHint: boolean;
};

type BeforeInstallPromptEvent = Event & {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

type Listener = (state: PwaState) => void;

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let state: PwaState = {
  standalone: false,
  canInstall: false,
  showIosInstallHint: false,
};
const listeners = new Set<Listener>();

function isStandalone() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    Boolean((navigator as Navigator & { standalone?: boolean }).standalone)
  );
}

function isIos() {
  return (
    /iPad|iPhone|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

function emit(partial: Partial<PwaState>) {
  state = { ...state, ...partial };
  for (const listener of listeners) listener(state);
}

export function initializePwa() {
  if (typeof window === "undefined") return;
  emit({ standalone: isStandalone(), showIosInstallHint: isIos() && !isStandalone() });
  window.addEventListener("beforeinstallprompt", (event) => {
    if (isStandalone()) return;
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    emit({ canInstall: true });
  });
  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    emit({ canInstall: false, standalone: true });
  });
}

export function subscribePwa(listener: Listener) {
  listeners.add(listener);
  listener(state);
  return () => {
    listeners.delete(listener);
  };
}

export async function installPwa() {
  if (!deferredPrompt) return false;
  await deferredPrompt.prompt();
  const choice = await deferredPrompt.userChoice;
  deferredPrompt = null;
  emit({ canInstall: false });
  return choice.outcome === "accepted";
}
