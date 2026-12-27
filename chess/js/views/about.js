import { el } from '../util.js';

const link = (href, text) => el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);

export function mount(root) {
  root.append(el('div', { class: 'prose' },
    el('h1', {}, 'About'),
    el('h2', {}, 'Where your games go'),
    el('p', {}, 'Your games, their analysis and your settings are stored in this browser on your device. They are not uploaded to this website. Stockfish is downloaded once and then runs on your device.'),
    el('p', {}, 'When you import from Chess.com, your browser asks Chess.com directly for the public games of the username you typed.'),
    el('p', {}, 'Clearing this site’s data in your browser deletes the games. Keep a backup file, or save to a folder on your PC, from ', el('a', { href: '#/settings' }, 'Settings'), '.'),
    el('h2', {}, 'How accurate it is'),
    el('p', {}, 'The engine is the small version of Stockfish 19. It is far stronger than any human player, but weaker than the full desktop version, so a few verdicts will differ from a long desktop analysis.'),
    el('h2', {}, 'Open source'),
    el('p', {}, 'This app is free software under the ', link('licenses/GPL-3.0.html', 'GNU General Public License, version 3'), '. Its source is the very files your browser loads, readable and unpacked, and also available ', link('https://github.com/P-sinkar/P-sinkar.github.io/tree/main/chess', 'on GitHub'), '. It comes without any warranty.'),
    el('ul', {},
      el('li', {}, link('https://github.com/nmrugg/stockfish.js/tree/v19.0.2', 'Stockfish.js 19.0.2'), ' by Nathan Rugg and Chess.com, based on ', link('https://github.com/official-stockfish/Stockfish', 'Stockfish'), ' (', link('licenses/GPL-3.0.html', 'GPL 3'), ')'),
      el('li', {}, link('https://github.com/lichess-org/chessground/tree/v9.2.1', 'Chessground 9.2.1'), ' by Lichess, the board (', link('licenses/chessground-GPL-3.0.html', 'GPL 3'), ')'),
      el('li', {}, link('https://github.com/jhlywa/chess.js', 'chess.js'), ' by Jeff Hlywa, the rules of chess (', link('licenses/chess.js-BSD-2-Clause.html', 'BSD'), ')'),
      el('li', {}, 'Typefaces ', link('licenses/SchibstedGrotesk-OFL.html', 'Schibsted Grotesk'), ' and ', link('licenses/Spectral-OFL.html', 'Spectral'), ' (Open Font License)')),
    el('p', { class: 'muted' }, 'Not affiliated with Chess.com, Lichess or the Stockfish team.')));
}
