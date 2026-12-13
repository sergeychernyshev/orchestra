import { getScore } from '../scores';
import { getSet } from '../sets';
import qrcode from 'qrcode-generator';
import { iconSprite } from './icons';

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function esc(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

/** JSON that is safe to embed inside a <script type="application/json"> element. */
export function json(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

export function layout(options: {
  title: string;
  body: string;
  module?: string;
  data?: unknown;
  bodyClass?: string;
  icons?: boolean;
}): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="dark" />
    <meta name="theme-color" content="#0d0d0d" />
    <title>${esc(options.title)}</title>
    <link rel="icon" href="/icon.svg" type="image/svg+xml" />
    <link rel="stylesheet" href="/styles.css" />
    ${options.data !== undefined ? `<script type="application/json" id="room-data">${json(options.data)}</script>` : ''}
    ${options.module ? `<script type="module" src="${esc(options.module)}"></script>` : ''}
  </head>
  <body class="${esc(options.bodyClass ?? '')}">
    ${options.icons ? iconSprite() : ''}
    ${options.body}
  </body>
</html>`;
}

/** SVG QR code for the players' join address. */
export function joinQr(joinUrl: string): string {
  const qr = qrcode(0, 'M');
  qr.addData(joinUrl);
  qr.make();
  // the QR standard requires a quiet zone of 4 modules on every side; margin is in the same units as cellSize
  return qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
}

/**
 * The closing curtain. Rendered hidden into live pages, so they can draw it the moment the room closes,
 * and visible on its own for anyone who opens a room that has already closed.
 */
export function curtain(open: boolean): string {
  return `
    <div class="curtain" data-curtain${open ? '' : ' hidden'}>
      <div class="drape left"></div>
      <div class="drape right"></div>
      <p class="curtain-text" role="status"><strong>Thank you!</strong><span>The concert is over. You can close this page.</span></p>
    </div>`;
}

/** What players and the big screen get when the room has already closed: no script, nothing left running. */
export function renderClosed(roomId: string): string {
  return layout({ title: `Orchestra ${roomId}`, body: curtain(true) });
}

/** Both credit lines: who made the sounds in use, and who typeset the score when it asks to be credited. */
export function credits(state: { setId: string; scoreId: string }, className = 'hint'): string {
  const credit = getScore(state.scoreId)?.credit ?? '';
  return `${setCredit(state.setId, className)}<p class="${className}" data-score-credit${credit ? '' : ' hidden'}>${esc(credit)}</p>`;
}

/** Who made the sounds in use, and under which licence: the Creative Commons sets must be credited wherever they play. */
export function setCredit(setId: string, className = 'hint'): string {
  const set = getSet(setId);
  const text = set?.license
    ? `Sounds: ${esc(set.credit)}, <a href="${esc(set.licenseUrl)}" target="_blank" rel="noopener">${esc(set.license)}</a>.`
    : '';
  return `<p class="${className}" data-set-credit data-set="${esc(set?.id ?? '')}"${text ? '' : ' hidden'}>${text}</p>`;
}
