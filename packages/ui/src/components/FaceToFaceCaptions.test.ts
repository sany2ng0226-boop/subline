import { expect, it, vi } from 'vitest';
import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import FaceToFaceCaptions from './FaceToFaceCaptions.vue';
import type { TranscriptLine } from '../composables/useTranscription';

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));

it('keeps originals, translated text and provisional lines on the correct side', async () => {
  const line = (id: number, lang: string, text: string, translation = '',
    translationLang?: TranscriptLine['translationLang']): TranscriptLine => ({
    id, displayId: id, lang, text, translation, translationLang, time: '', translating: false, failed: false,
  });
  const draft = line(4, 'zh', 'また明日ですね');
  const lines = [
    line(1, 'zh', '下午见', '午後に会いましょう', 'ja'),
    line(2, 'ja', '了解です', '我明白了', 'zh'),
    line(3, 'en', 'Previous or other speech'),
  ];
  const html = await renderToString(createSSRApp({
    render: () => h(FaceToFaceCaptions, {
      lines, draft, partial: draft.text, stablePartial: draft.text, recording: true, translateOn: true,
    }),
  }));
  const [chinese, japanese] = Array.from(html.matchAll(/<section[^>]*>(.*?)<\/section>/gs), (match) => match[1]);
  expect(chinese).toContain('下午见');
  expect(chinese).toContain('午後に会いましょう');
  expect(chinese).not.toContain('了解です');
  expect(japanese).toContain('了解です');
  expect(japanese).toContain('我明白了');
  const provisional = japanese.match(/<article data-caption-id="4"[^>]*>(.*?)<\/article>/s)?.[1];
  expect(provisional).toContain('lang="ja"');
  expect(provisional).toContain(draft.text);
  expect(japanese).not.toContain('下午见');
  expect(html.split('</section>').at(-1)).toContain('Previous or other speech');
});
