/**
 * Erkennt typische iPhone-/iPod-Touch-Umgebungen (Safari, PWA auf dem Gerät).
 * Kein iPad (größerer Arbeitsbereich — bleibt bei Desktop-Layout).
 * Optional: iOS-Geräte mit "Request Desktop Website" melden sich teils als Macintosh;
 * dann Touch + schmale Viewport-Höhe als Zusatzsignal.
 */
export function detectIphoneStudio() {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/iPhone|iPod/.test(ua)) return true;
  if (/iPad/.test(ua)) return false;
  const platform = navigator.platform || '';
  const maxTouch = typeof navigator.maxTouchPoints === 'number' ? navigator.maxTouchPoints : 0;
  const looksIosDesktopUa = platform === 'MacIntel' && maxTouch > 1;
  if (looksIosDesktopUa && window.innerWidth <= 430 && window.innerHeight <= 932) return true;
  return false;
}
