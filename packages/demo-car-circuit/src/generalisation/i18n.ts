// RL 3 page i18n: same mechanism as the RL 2 page (fr/en dictionaries, `?lang=`,
// then localStorage, then navigator.language; DOM title and lang kept in sync).
// The fr/en structures must match: any difference is a type error.
import fr from './locales/fr.json';
import en from './locales/en.json';

export type Language = 'fr' | 'en';

type Messages = typeof fr;

const resources: Record<Language, Messages> = { fr, en };

const hasDom = typeof window !== 'undefined' && typeof document !== 'undefined';

const detect = (): Language => {
  if (!hasDom) return 'fr';
  const fromUrl = new URLSearchParams(window.location.search).get('lang');
  if (fromUrl === 'fr' || fromUrl === 'en') return fromUrl;
  const stored = window.localStorage?.getItem('lang');
  if (stored === 'fr' || stored === 'en') return stored;
  return navigator.language.startsWith('fr') ? 'fr' : 'en';
};

let lang: Language = detect();
const listeners = new Set<() => void>();

function lookup(messages: Messages, key: string): string | undefined {
  let node: unknown = messages;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === 'string' ? node : undefined;
}

function syncDom(): void {
  if (!hasDom) return;
  document.documentElement.lang = lang;
  document.title = t('rl3.title');
}

/** Translates `key`; `{name}` tokens are replaced by `vars.name`. */
export function t(key: string, vars?: Record<string, string | number>): string {
  const message = lookup(resources[lang], key) ?? key;
  if (!vars) return message;
  return message.replace(/\{(\w+)\}/g, (token, name: string) => (name in vars ? String(vars[name]) : token));
}

export function getLanguage(): Language {
  return lang;
}

export function setLanguage(next: Language): void {
  lang = next;
  if (hasDom) {
    window.localStorage?.setItem('lang', next);
    const url = new URL(window.location.href);
    if (url.searchParams.has('lang')) {
      url.searchParams.set('lang', next);
      window.history.replaceState(null, '', url);
    }
  }
  syncDom();
  listeners.forEach((listener) => listener());
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Every key of a dictionary, dotted (used by the locale test). */
export function keysOf(node: unknown, prefix = ''): string[] {
  if (typeof node !== 'object' || node === null) return [prefix];
  return Object.entries(node).flatMap(([k, v]) => keysOf(v, prefix ? `${prefix}.${k}` : k));
}

export const LOCALES = resources;

syncDom();
