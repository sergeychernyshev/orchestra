// Instrument icons, drawn on a 48×48 grid with the current text colour. The sprite is inlined once per page
// and each icon is then referenced with <svg class="icon"><use href="#i-violin" /></svg>.

import catalog from '../instrument-catalog.json';
import percussionCatalog from '../percussion-catalog.json';

const SYMBOLS: Record<string, string> = {
  flute: `
    <g transform="rotate(-38 24 24)">
      <rect x="2" y="20" width="44" height="8" rx="4" />
      <ellipse cx="10.5" cy="24" rx="2.6" ry="1.7" />
      <g fill="currentColor" stroke="none">
        <circle cx="19" cy="24" r="1.7" /><circle cx="25" cy="24" r="1.7" /><circle cx="31" cy="24" r="1.7" />
        <circle cx="37" cy="24" r="1.7" />
      </g>
    </g>`,
  violin: `
    <g transform="rotate(32 24 24)">
      <path d="M24 15c-5 0-7.500 3.500-6.500 7 1.500 2 1.500 4.200-.8 6.200-3.200 4-.5 12.800 7.300 12.800s10.500-8.800 7.300-12.800c-2.300-2-2.300-4.200-.8-6.200 1-3.500-1.500-7-6.500-7z" />
      <path d="M24 15V3M21 4.500h6M21 8h6M21.500 31.500h5M24 33.500V40" />
    </g>
    <path d="M5 13 40 44" />
    <path d="M5 13l3.500-.5M40 44l-3.200-.4" />`,
  cello: `
    <path d="M24 12c-6.500 0-9.500 4.500-8.200 9 1.800 2.500 1.800 5-1 7.500-4 5-.6 15 9.200 15s13.200-10 9.200-15c-2.800-2.500-2.800-5-1-7.500 1.300-4.500-1.700-9-8.200-9z" />
    <path d="M24 12V2M20.500 3.500h7M20.500 7h7M20.500 33h7M24 35.500V43.500M24 43.500V47" />
    <path d="M19.500 25.500c-1 1.500-1 3 0 4.500M28.500 25.500c1 1.500 1 3 0 4.500" />`,
  marimba: `
    <rect x="3" y="17" width="5" height="27" rx="1.500" /><rect x="10.500" y="18.500" width="5" height="24" rx="1.500" />
    <rect x="18" y="20" width="5" height="21" rx="1.500" /><rect x="25.500" y="21.500" width="5" height="18" rx="1.500" />
    <rect x="33" y="23" width="5" height="15" rx="1.500" /><rect x="40.500" y="24.500" width="5" height="12" rx="1.500" />
    <path d="M12 11 3 3M28 12l9-9" />
    <circle cx="13.500" cy="12.500" r="2.600" fill="currentColor" /><circle cx="26.500" cy="13.500" r="2.600" fill="currentColor" />`,
  timpani: `
    <path d="M7 20c0 11 6 19 17 19s17-8 17-19" />
    <ellipse cx="24" cy="20" rx="17" ry="4.500" />
    <path d="M15 36.500 11 46M33 36.500 37 46M24 39v7M13 24v6M24 25v7M35 24v6" />
    <path d="M15 9 5 2M33 9l10-7" />
    <circle cx="16.500" cy="10.500" r="2.600" fill="currentColor" /><circle cx="31.500" cy="10.500" r="2.600" fill="currentColor" />`,
  drum: `
    <ellipse cx="24" cy="15" rx="17" ry="6" />
    <path d="M7 15v18c0 3.300 7.600 6 17 6s17-2.700 17-6V15" />
    <path d="M7 24c0 3.300 7.600 6 17 6s17-2.700 17-6" opacity=".5" />
    <path d="M15 4 26 13M35 3 27 12" />`,
  cymbals: `
    <ellipse cx="24" cy="17" rx="20" ry="5" transform="rotate(-10 24 17)" />
    <ellipse cx="24" cy="32" rx="20" ry="5" transform="rotate(10 24 32)" />
    <path d="M24 13.500V8M24 35.500V41" />
    <circle cx="24" cy="6.500" r="1.800" fill="currentColor" /><circle cx="24" cy="42.500" r="1.800" fill="currentColor" />`,
  shaker: `
    <ellipse cx="31" cy="15" rx="11" ry="9" transform="rotate(-40 31 15)" />
    <path d="M23.500 23 6 43" />
    <path d="M27 12.500l.01 0M32 16l.01 0M34 10.500l.01 0" stroke-width="3" />`,
  bell: `
    <path d="M15 12h18l6 26H9z" />
    <path d="M19 12V6h10v6" />
    <path d="M24 30v6" /><circle cx="24" cy="39" r="2.400" fill="currentColor" />`,
  block: `
    <rect x="6" y="18" width="36" height="18" rx="3" />
    <path d="M10 24h28" />
    <path d="M30 4 20 15" /><circle cx="19" cy="16" r="2.600" fill="currentColor" />`,
  triangle: `
    <path d="M24 6 6 40h30" />
    <path d="M24 6l15.500 29" />
    <path d="M24 6V1M31 22l12-9" />`,
  piano: `
    <rect x="4" y="10" width="40" height="28" rx="2.500" />
    <path d="M12 10v28M20 10v28M28 10v28M36 10v28" />
    <g fill="currentColor"><rect x="9.500" y="10" width="5" height="16" rx="1" /><rect x="17.500" y="10" width="5" height="16" rx="1" />
    <rect x="33.500" y="10" width="5" height="16" rx="1" /></g>`,
  trumpet: `
    <path d="M3 22h23" />
    <path d="M26 22c7 0 11-3 16-9v18c-5-6-9-9-16-9z" />
    <rect x="10" y="22" width="14" height="10" rx="5" />
    <path d="M13 22v-7M17 22v-7M21 22v-7M11.500 15h3M15.500 15h3M19.500 15h3" />
    <path d="M3 19.500v5" />`,
  clarinet: `
    <g transform="rotate(-52 24 24)">
      <path d="M2 21.500h6l2-1h27c3 0 7-3 9-4v15c-2-1-6-4-9-4H10l-2-1H2z" />
      <g fill="currentColor" stroke="none">
        <circle cx="15" cy="24" r="1.600" /><circle cx="20.500" cy="24" r="1.600" /><circle cx="26" cy="24" r="1.600" />
        <circle cx="31.500" cy="24" r="1.600" />
      </g>
    </g>`,
  harp: `
    <path d="M12 44V8c0-3 3-4.500 5-3 4 3 6 9 13 9 4 0 7-2 9-4" />
    <path d="M39 10c0 14-10 28-27 34" />
    <path d="M17 9v32M22 12.500v26M27 14v21M32 14v15.500M36 13v9" />
    <path d="M8 44h9" />`,
};

/** Hidden sprite holding an icon for every instrument (relatives share a drawing); include once per page. */
export function iconSprite(): string {
  const symbols = Object.entries({ ...catalog, ...percussionCatalog })
    .map(([id, { icon }]) => `<symbol id="i-${id}" viewBox="0 0 48 48">${SYMBOLS[icon]}</symbol>`)
    .join('');
  return `<svg class="sprite" aria-hidden="true">${symbols}</svg>`;
}

export function icon(instrument: string): string {
  return `<svg class="icon" aria-hidden="true"><use href="#i-${instrument}" /></svg>`;
}
