import { esc, layout } from './layout';

export function renderLanding(error?: string): string {
  return layout({
    title: 'Orchestra',
    bodyClass: 'landing',
    body: `
    <main>
      <h1>Orchestra</h1>
      <p class="lede">One conductor, a room full of phones, every phone an instrument — all playing in time.</p>
      ${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}

      <section class="card">
        <h2>Play</h2>
        <form action="/join" method="get" class="row">
          <label for="code">Concert hall code</label>
          <input id="code" name="code" placeholder="ABC-123" autocomplete="off" autocapitalize="characters" required
            pattern="\\s*[A-Za-z]{3}[\\s\\-]?[0-9]{3}\\s*" title="Three letters and three digits, like ABC-123" />
          <button>Join</button>
        </form>
      </section>

      <section class="card">
        <h2>Conduct</h2>
        <p>Open a concert hall, share its code, check everyone's sync, then start the piece from your device.</p>
        <form action="/halls" method="post">
          <button class="primary">Open a concert hall</button>
        </form>
      </section>
    </main>`,
  });
}
