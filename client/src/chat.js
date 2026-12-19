// Chat-Fenster: im Spiel (Team bzw. alle), in der Lobby und in der Party. Nachrichten werden nur als Text
// eingesetzt (textContent), nie als HTML.
import { CHAT_MAX } from '../../shared/social.js';

const CHANNEL_NAMES = { team: 'Team', all: 'All', lobby: 'Lobby', party: 'Party', ping: 'Ping', sys: '' };
const KEEP = 40; // Zeilen im Verlauf
const FADE_MS = 10000; // im Spiel: geschlossene Zeilen nach 10 s ausblenden

export class ChatBox {
  /**
   * @param {HTMLElement} root  Behälter mit .chat-log (ul) und form.chat-form > input
   * @param {object} opts
   * @param {(text: string) => void} opts.onSend
   * @param {boolean} [opts.fades]  Im Spiel: Zeilen verblassen, die Eingabe ist nur auf Enter offen
   * @param {() => void} [opts.onClose]
   */
  constructor(root, { onSend, fades = false, onClose = null } = {}) {
    this.root = root;
    this.log = root.querySelector('.chat-log');
    this.form = root.querySelector('.chat-form');
    this.input = root.querySelector('input');
    this.label = root.querySelector('.chat-ch');
    this.fades = fades;
    this.onSend = onSend;
    this.onClose = onClose;
    this.isOpen = !fades;
    this.input.maxLength = CHAT_MAX;
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = this.input.value.trim();
      this.input.value = '';
      if (text) this.onSend?.(text);
      if (this.fades) this.close();
    });
    this.input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape' && this.fades) {
        e.preventDefault();
        this.close();
      }
    });
    if (fades) this.input.addEventListener('blur', () => this.close());
  }

  // msg = { ch, name, text, color }
  add(msg) {
    const li = document.createElement('li');
    li.className = `ch-${msg.ch || 'sys'}`;
    const ch = CHANNEL_NAMES[msg.ch] ?? '';
    if (ch && this.fades) {
      const tag = document.createElement('span');
      tag.className = 'chat-tag';
      tag.textContent = `[${ch}]`;
      li.append(tag, ' ');
    }
    if (msg.name) {
      const b = document.createElement('b');
      b.textContent = msg.name;
      if (msg.color) b.style.color = msg.color;
      li.append(b, ': ');
    }
    li.append(document.createTextNode(msg.text));
    li.dataset.t = String(performance.now());
    this.log.append(li);
    while (this.log.children.length > KEEP) this.log.firstElementChild.remove();
    this.log.scrollTop = this.log.scrollHeight;
    if (this.fades) {
      setTimeout(() => li.classList.add('old'), FADE_MS);
    }
  }

  // Eingabezeile öffnen (im Spiel mit Enter). channel = Beschriftung vor der Zeile
  open(channel = '') {
    if (this.label) this.label.textContent = channel;
    this.isOpen = true;
    this.root.classList.add('open');
    this.form.hidden = false;
    this.input.focus({ preventScroll: true });
  }

  close() {
    if (!this.fades || !this.isOpen) return;
    this.isOpen = false;
    this.root.classList.remove('open');
    this.form.hidden = true;
    this.input.value = '';
    this.input.blur();
    this.onClose?.();
  }

  clear() {
    this.log.innerHTML = '';
  }
}
