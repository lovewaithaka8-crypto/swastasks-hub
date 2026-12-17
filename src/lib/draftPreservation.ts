const DRAFT_STORAGE_KEY = 'swas_preserved_draft_v1';
const DRAFT_TTL_MS = 10 * 60 * 1000;

interface PreservedFieldEntry {
  key: string;
  tag: 'input' | 'textarea' | 'select';
  type?: string;
  value: string;
  checked?: boolean;
}

interface PreservedDraftPayload {
  savedAt: number;
  url: string;
  scrollY: number;
  fields: PreservedFieldEntry[];
}

function computeFieldKey(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, idx: number): string {
  const tag = el.tagName.toLowerCase();
  const id = el.id?.trim();
  const name = el.getAttribute('name')?.trim();
  const aria = el.getAttribute('aria-label')?.trim();
  const placeholder = el.getAttribute('placeholder')?.trim();
  const type = el.getAttribute('type')?.trim() || '';
  return `${tag}:${id || name || aria || placeholder || `idx_${idx}`}:${type}`;
}

function setReactNativeValue(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  nextValue: string,
  checked?: boolean
): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : HTMLInputElement.prototype;

  if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
    if (typeof checked === 'boolean' && el.checked !== checked) {
      el.click();
    }
    return;
  }

  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  if (descriptor && typeof descriptor.set === 'function') {
    descriptor.set.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

export function captureUnsavedDraftsBeforeReload(): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 0;
  try {
    const fields: PreservedFieldEntry[] = [];
    const nodes = document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
      'input, textarea, select'
    );
    nodes.forEach((el, idx) => {
      if (el.disabled || (el as HTMLInputElement).readOnly) return;
      const tag = el.tagName.toLowerCase() as 'input' | 'textarea' | 'select';
      if (el instanceof HTMLInputElement) {
        const t = (el.type || 'text').toLowerCase();
        if (['password', 'file', 'hidden', 'submit', 'button', 'reset'].includes(t)) return;
        if (t === 'checkbox' || t === 'radio') {
          fields.push({
            key: computeFieldKey(el, idx),
            tag,
            type: t,
            value: el.value,
            checked: el.checked,
          });
          return;
        }
        if (!el.value.trim()) return;
        fields.push({
          key: computeFieldKey(el, idx),
          tag,
          type: t,
          value: el.value,
        });
        return;
      }
      if (!el.value.trim()) return;
      fields.push({
        key: computeFieldKey(el, idx),
        tag,
        value: el.value,
      });
    });

    const payload: PreservedDraftPayload = {
      savedAt: Date.now(),
      url: `${window.location.pathname}${window.location.search}${window.location.hash}`,
      scrollY: window.scrollY || 0,
      fields,
    };
    window.sessionStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(payload));
    return fields.length;
  } catch {
    return 0;
  }
}

export function restorePreservedDraftsAfterReload(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  let parsed: PreservedDraftPayload | null = null;
  try {
    const raw = window.sessionStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return;
    parsed = JSON.parse(raw) as PreservedDraftPayload;
    window.sessionStorage.removeItem(DRAFT_STORAGE_KEY);
  } catch {
    return;
  }

  if (!parsed || Date.now() - parsed.savedAt > DRAFT_TTL_MS) return;

  const targetUrl = parsed.url;
  const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (targetUrl && targetUrl !== currentUrl) {
    try {
      window.history.replaceState({}, '', targetUrl);
    } catch {
      // ignore history errors
    }
  }

  if (!parsed.fields.length) return;
  const remaining = new Map(parsed.fields.map((f) => [f.key, f]));

  const attemptRestore = () => {
    const nodes = document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
      'input, textarea, select'
    );
    nodes.forEach((el, idx) => {
      const key = computeFieldKey(el, idx);
      const saved = remaining.get(key);
      if (!saved) return;
      if (el instanceof HTMLInputElement && (saved.type === 'checkbox' || saved.type === 'radio')) {
        if (typeof saved.checked === 'boolean' && el.checked !== saved.checked) {
          setReactNativeValue(el, saved.value, saved.checked);
        }
        remaining.delete(key);
        return;
      }
      if (!el.value.trim() && saved.value) {
        setReactNativeValue(el, saved.value);
      }
      remaining.delete(key);
    });
  };

  attemptRestore();
  if (parsed.scrollY > 0) {
    window.setTimeout(() => window.scrollTo({ top: parsed!.scrollY, behavior: 'auto' }), 150);
  }

  if (remaining.size === 0) return;

  const observer = new MutationObserver(() => {
    attemptRestore();
    if (remaining.size === 0) {
      observer.disconnect();
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  window.setTimeout(() => observer.disconnect(), 4000);
}
