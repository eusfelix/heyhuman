/**
 * Formatare mesaje pentru Matrix.
 *
 * Agenții trimit text cu parse_mode Telegram (Markdown / MarkdownV2 / HTML) sau
 * text simplu; botul însuși folosește HTML-ul Telegram din catalogul i18n.
 * Matrix cere `body` (text simplu) + opțional `formatted_body` (HTML restrâns,
 * `format: org.matrix.custom.html`). Funcțiile de aici fac conversia, fără
 * dependențe, și curăță HTML-ul la subsetul acceptat de specificația Matrix.
 */

const ALLOWED_TAGS = new Set([
  'b', 'strong', 'i', 'em', 'u', 's', 'del', 'code', 'pre', 'a', 'blockquote', 'br', 'p',
  'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'sub', 'sup', 'span', 'details', 'summary',
]);
const TAG_ALIASES = { ins: 'u', strike: 'del', 'tg-spoiler': 'span' };
const SAFE_HREF = /^(https?:|mailto:|matrix:|magnet:|tel:)/i;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function escapeHtml(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/"/g, '&quot;');
}

export function decodeEntities(text) {
  return String(text).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(code); } catch { return m; }
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function parseAttrs(raw) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m;
  while ((m = re.exec(raw ?? '')) !== null) {
    attrs[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

/**
 * Curăță HTML la subsetul Matrix: taguri permise, atribute filtrate (href doar
 * http/https/mailto/matrix), restul tagurilor sunt scoase (textul rămâne).
 * Newline-urile din afara <pre> devin <br>.
 */
export function sanitizeHtml(html) {
  const src = String(html ?? '');
  const out = [];
  const stack = [];
  let preDepth = 0;
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s[^<>]*)?)\s*(\/?)>|([^<]+)|</g;
  let m;
  while ((m = re.exec(src)) !== null) {
    if (m[5] !== undefined) {
      // Text: păstrăm entitățile existente, escapăm doar & rătăcit și newline-urile.
      let text = m[5].replace(/&(?!(?:#x?[0-9a-f]+|[a-z]+);)/gi, '&amp;').replace(/>/g, '&gt;');
      if (preDepth === 0) text = text.replace(/\r?\n/g, '<br>');
      out.push(text);
    } else if (m[2] === undefined) {
      out.push('&lt;');
    } else {
      const closing = m[1] === '/';
      let tag = m[2].toLowerCase();
      const attrs = parseAttrs(m[3]);
      let extra = '';
      if (tag === 'span' && (attrs.class ?? '').includes('tg-spoiler')) extra = ' data-mx-spoiler';
      if (TAG_ALIASES[tag]) {
        if (tag === 'tg-spoiler') extra = ' data-mx-spoiler';
        tag = TAG_ALIASES[tag];
      }
      if (!ALLOWED_TAGS.has(tag)) continue;
      if (tag === 'br' || tag === 'hr') {
        if (!closing) out.push(`<${tag}>`);
        continue;
      }
      if (closing) {
        const idx = stack.lastIndexOf(tag);
        if (idx === -1) continue;
        while (stack.length > idx) {
          const t = stack.pop();
          if (t === 'pre') preDepth -= 1;
          out.push(`</${t}>`);
        }
        continue;
      }
      let attrText = extra;
      if (tag === 'a') {
        const href = attrs.href ?? '';
        if (SAFE_HREF.test(href)) attrText += ` href="${escapeAttr(href)}"`;
      } else if (tag === 'code' && /^language-[\w+#-]{1,30}$/.test(attrs.class ?? '')) {
        attrText += ` class="${attrs.class}"`;
      } else if (tag === 'ol' && /^\d{1,6}$/.test(attrs.start ?? '')) {
        attrText += ` start="${attrs.start}"`;
      }
      if (tag === 'pre') preDepth += 1;
      stack.push(tag);
      out.push(`<${tag}${attrText}>`);
    }
  }
  while (stack.length > 0) {
    const t = stack.pop();
    out.push(`</${t}>`);
  }
  return out.join('');
}

/** HTML (subset) → text simplu lizibil. */
export function htmlToText(html) {
  let s = String(html ?? '');
  s = s.replace(/<a\s[^>]*href\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (m, href, inner) => {
    const text = inner.replace(/<[^>]*>/g, '');
    const h = decodeEntities(href);
    return text.trim() === h || !SAFE_HREF.test(h) ? text : `${text} (${h})`;
  });
  s = s.replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|blockquote|pre|ul|ol)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<\/li>/gi, '\n')
    .replace(/<[^>]*>/g, '');
  return decodeEntities(s).replace(/\n{3,}/g, '\n\n').trim();
}

// ── Markdown Telegram → {html, text} ────────────────────────────────────────

const V2_SPECIAL = new Set('_*[]()~`>#+-=|{}.!\\'.split(''));

/**
 * Convertor pentru Markdown-ul Telegram. `v2` = MarkdownV2 (escape cu \, __sub__,
 * ~strike~, ||spoiler||); altfel Markdown „legacy" (*bold*, _italic_, `code`).
 * Tolerant: markerii fără pereche rămân text.
 */
export function telegramMarkdownToHtml(input, { v2 = false } = {}) {
  const s = String(input ?? '');
  let html = '';
  let text = '';
  const pushText = (t) => { html += escapeHtml(t).replace(/\r?\n/g, '<br>'); text += t; };

  // 1) Blocuri ```...```
  const parts = s.split(/(```[\s\S]*?```)/g);
  for (const part of parts) {
    if (part.startsWith('```') && part.endsWith('```') && part.length >= 6) {
      let body = part.slice(3, -3);
      let lang = '';
      const nl = body.indexOf('\n');
      if (nl > -1 && /^[\w+#-]{1,30}$/.test(body.slice(0, nl).trim()) && body.slice(0, nl).trim()) {
        lang = body.slice(0, nl).trim();
        body = body.slice(nl + 1);
      } else if (nl === 0) {
        body = body.slice(1);
      }
      const cls = lang ? ` class="language-${lang}"` : '';
      html += `<pre><code${cls}>${escapeHtml(body)}</code></pre>`;
      text += `${body}\n`;
      continue;
    }
    html += inline(part);
  }
  return { html, text: text.trim() };

  function inline(str) {
    let out = '';
    let i = 0;
    const tagFor = (m) => ({ '*': 'b', _: 'i', '~': 's', __: 'u', '||': 'span data-mx-spoiler' }[m]);
    const closeTag = (m) => tagFor(m).split(' ')[0];
    const find = (marker, from) => {
      let j = from;
      while (j < str.length) {
        if (str[j] === '\\' && v2) { j += 2; continue; }
        if (str.startsWith(marker, j)) return j;
        j += 1;
      }
      return -1;
    };
    while (i < str.length) {
      const ch = str[i];
      if (v2 && ch === '\\' && i + 1 < str.length) {
        pushLiteral(str[i + 1]); i += 2; continue;
      }
      if (!v2 && ch === '\\' && i + 1 < str.length && '_*`['.includes(str[i + 1])) {
        pushLiteral(str[i + 1]); i += 2; continue;
      }
      if (ch === '`') {
        const end = str.indexOf('`', i + 1);
        if (end > i) {
          const code = str.slice(i + 1, end);
          out += `<code>${escapeHtml(code)}</code>`;
          text += code;
          i = end + 1;
          continue;
        }
      }
      if (ch === '[') {
        const m = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(str.slice(i));
        if (m) {
          const href = v2 ? m[2].replace(/\\(.)/g, '$1') : m[2];
          out += SAFE_HREF.test(href) ? `<a href="${escapeAttr(href)}">${escapeHtml(m[1])}</a>` : escapeHtml(m[1]);
          text += SAFE_HREF.test(href) && m[1] !== href ? `${m[1]} (${href})` : m[1];
          i += m[0].length;
          continue;
        }
      }
      let marker = null;
      if (v2 && str.startsWith('__', i)) marker = '__';
      else if (v2 && str.startsWith('||', i)) marker = '||';
      else if (ch === '*' || ch === '_' || (v2 && ch === '~')) marker = ch;
      if (marker) {
        const end = find(marker, i + marker.length);
        const inner = end > i + marker.length ? str.slice(i + marker.length, end) : null;
        if (inner !== null && inner.trim() !== '' && !(marker === '_' && /\w/.test(str[i - 1] ?? ''))) {
          const tag = tagFor(marker);
          out += `<${tag}>${inline(inner)}</${closeTag(marker)}>`;
          i = end + marker.length;
          continue;
        }
      }
      pushLiteral(ch);
      i += 1;
    }
    return out;

    function pushLiteral(c) {
      out += c === '\n' ? '<br>' : escapeHtml(c);
      text += c;
    }
  }
}

/**
 * Pregătește conținutul unui m.room.message (m.text/m.notice) din textul agentului.
 * @param {string} text
 * @param {'Markdown'|'MarkdownV2'|'HTML'|undefined} parseMode
 */
export function buildTextContent(text, parseMode, { msgtype = 'm.text' } = {}) {
  const raw = String(text ?? '');
  if (parseMode === 'HTML') {
    const html = sanitizeHtml(raw);
    return { msgtype, body: htmlToText(raw), format: 'org.matrix.custom.html', formatted_body: html };
  }
  if (parseMode === 'Markdown' || parseMode === 'MarkdownV2') {
    const { html, text: plain } = telegramMarkdownToHtml(raw, { v2: parseMode === 'MarkdownV2' });
    return { msgtype, body: plain, format: 'org.matrix.custom.html', formatted_body: html };
  }
  return { msgtype, body: raw };
}

/** Comenzile botului: `/agent` din catalogul i18n (Telegram) → `!agent` (Matrix). */
export function toMatrixCommands(text) {
  return String(text).replace(
    /(^|[\s>(;])\/(agents?|replies|language|start|help|keys|setup|status|menu)\b/g,
    '$1!$2'
  );
}

/**
 * Elimină fallback-ul de reply din `body` (liniile "> <@user> ..." urmate de o
 * linie goală) — clienții vechi îl includ în body; noi vrem doar textul userului.
 */
export function stripReplyFallback(body) {
  const s = String(body ?? '');
  if (!s.startsWith('> ')) return s;
  const lines = s.split('\n');
  let i = 0;
  while (i < lines.length && lines[i].startsWith('>')) i += 1;
  if (i < lines.length && lines[i].trim() === '') i += 1;
  return lines.slice(i).join('\n');
}
