export type AppIconVariant = 'light' | 'dark';

export const APP_ICON_KEY = 'sohbat.appIcon';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStorage(): StorageLike | null {
  return typeof localStorage === 'undefined' ? null : localStorage;
}

export function normalizeAppIconVariant(value: string | null | undefined): AppIconVariant {
  return value === 'dark' ? 'dark' : 'light';
}

export function getStoredAppIcon(storage: StorageLike | null = defaultStorage()): AppIconVariant {
  try {
    return normalizeAppIconVariant(storage?.getItem(APP_ICON_KEY));
  } catch {
    return 'light';
  }
}

export function storeAppIcon(
  variant: AppIconVariant,
  storage: StorageLike | null = defaultStorage(),
): AppIconVariant {
  try {
    storage?.setItem(APP_ICON_KEY, variant);
  } catch {
    // Private mode / blocked storage: keep the in-memory choice for this session.
  }
  return variant;
}

/** Point the page favicon and touch icon at the chosen variant. */
export function applyFavicon(href: string, doc: Document = document): void {
  for (const selector of ['link[rel="icon"]', 'link[rel="apple-touch-icon"]']) {
    let link = doc.querySelector<HTMLLinkElement>(selector);
    if (!link) {
      link = doc.createElement('link');
      link.rel = selector.includes('apple') ? 'apple-touch-icon' : 'icon';
      doc.head.appendChild(link);
    }
    link.type = 'image/png';
    link.href = href;
  }
}
