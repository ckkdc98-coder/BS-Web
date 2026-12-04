/**
 * 將專案根相對路徑（例如 /cards/BS13/BS13-X01.webp）轉為支援 GitHub Pages 子路徑（/BS-Web/）的網址
 */
export function assetUrl(path: string): string {
  if (!path) return '';
  if (/^https?:\/\//i.test(path)) return path;
  const base = import.meta.env.BASE_URL || '/';
  const cleanBase = base.endsWith('/') ? base : `${base}/`;
  const cleanPath = path.startsWith('/') ? path.slice(1) : path;
  return `${cleanBase}${cleanPath}`;
}
