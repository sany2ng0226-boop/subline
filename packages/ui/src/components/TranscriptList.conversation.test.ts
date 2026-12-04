import { expect, it, vi } from 'vitest';
import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import TranscriptList from './TranscriptList.vue';
import type { TranscriptLine } from '../composables/useTranscription';

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));

function row(id: number, lang: string, text: string, translation = '',
  translationLang?: TranscriptLine['translationLang']): TranscriptLine {
  return { id, displayId: id, lang, text, translation, translationLang,
    time: '', translating: false, failed: false };
}

async function render(lines: TranscriptLine[], draft: TranscriptLine | null) {
  const html = await renderToString(createSSRApp({
    render: () => h(TranscriptList, {
      conversation: true, lines, draft, partial: draft?.text ?? '', stablePartial: '',
      recording: true, translateOn: true, emptyHint: '',
    }),
  }));
  return Array.from(html.matchAll(/<article[^>]*>(.*?)<\/article>/gs), match => match[1]);
}

it('shows the entire provisional original alongside the previous original and translation', async () => {
  const received = row(1, 'zh', '星期四下午三点见', '木曜日の午後3時に会いましょう', 'ja');
  const active = row(2, 'zh', 'はい、午後三時です');
  const [previous, draft] = await render([received], active);
  expect(previous).toContain(received.text);
  expect(previous).toContain(received.translation);
  expect(draft).toContain('main.conversationRecognizing');
  expect(draft).toContain('lang="ja"');
  expect(draft).toContain(active.text);
  expect(draft).not.toContain('caption-translation');
});

it('renders the finalized original and its own translation in the same card in spoken order', async () => {
  const first = row(1, 'zh', '你好', 'こんにちは', 'ja');
  const second = row(2, 'ja', '承知しました', '我知道了', 'zh');
  const [chinese, japanese] = await render([first, second], null);
  expect(chinese).toContain(first.text);
  expect(chinese).toContain(first.translation);
  expect(japanese).toContain(second.text);
  expect(japanese).toContain(second.translation);
  expect(japanese).toContain('lang="zh-Hans"');
  expect(japanese).not.toContain('main.conversationRecognizing');
});
