import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';

const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true
});

// 在单元格解析后识别换行，保留代码中的字面标签和其他 HTML 的转义。
md.inline.ruler.before('html_inline', 'inline_break', (state, silent) => {
  if (state.src[state.pos] !== '<') return false;
  const match = /^<br[ \t]*\/?>/i.exec(state.src.slice(state.pos, state.posMax));
  if (!match) return false;
  if (!silent) state.push('hardbreak', 'br', 0);
  state.pos += match[0].length;
  return true;
});

md.renderer.rules.table_open = () => '<div class="markdown-table"><table>\n';
md.renderer.rules.table_close = () => '</table></div>\n';

export function renderMarkdown(content: string) {
  return DOMPurify.sanitize(md.render(content));
}
