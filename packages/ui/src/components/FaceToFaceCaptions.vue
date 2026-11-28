<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { guardAsrLang } from '@rt/core';
import type { TranscriptLine } from '../composables/useTranscription';
import TranscriptList from './TranscriptList.vue';

const props = defineProps<{
  lines: TranscriptLine[];
  draft: TranscriptLine | null;
  partial: string;
  stablePartial?: string;
  recording: boolean;
  translateOn: boolean;
  targetLang?: string;
  announce?: boolean;
}>();

const { t } = useI18n();
const panels = [
  { lang: 'zh', label: 'main.chineseSpeech' },
  { lang: 'ja', label: 'main.japaneseSpeech' },
] as const;
const draftLang = computed(() => props.draft
  ? guardAsrLang(props.draft.text, props.draft.lang ?? '')
  : '');
const otherLines = computed(() => props.lines.filter((line) => !line.translationLang));
const otherDraft = computed(() => draftLang.value === 'zh' || draftLang.value === 'ja' ? null : props.draft);
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-2 p-3">
    <div class="face-panels">
      <section v-for="panel in panels" :key="panel.lang" :aria-label="t(panel.label)" class="face-panel">
        <h2>{{ t(panel.label) }}</h2>
        <transcript-list
          :lines="lines.filter((line) => line.translationLang && line.lang === panel.lang)"
          :draft="draftLang === panel.lang ? draft : null"
          :partial="partial"
          :stable-partial="stablePartial"
          :recording="recording"
          :translate-on="translateOn"
          :source-lang="panel.lang"
          :announce="announce"
          empty-hint=""
          compact
        />
      </section>
    </div>
    <details v-if="otherLines.length || otherDraft" class="other-captions">
      <summary>{{ t('main.otherCaptions') }}</summary>
      <div class="flex h-32 flex-col">
        <transcript-list
          :lines="otherLines"
          :draft="otherDraft"
          :partial="partial"
          :stable-partial="stablePartial"
          :translate-on="translateOn"
          :target-lang="targetLang"
          :announce="announce"
          empty-hint=""
          compact
        />
      </div>
    </details>
  </div>
</template>

<style scoped>
.face-panels {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  grid-template-rows: minmax(0, 1fr);
  flex: 1;
  min-height: 0;
  gap: 10px;
}
.face-panel {
  display: flex;
  min-height: 0;
  flex-direction: column;
  border: 1px solid var(--rt-ink-3);
  border-radius: 12px;
  overflow: hidden;
}
.face-panel h2 {
  margin: 0;
  padding: 8px 12px;
  background: var(--rt-surface);
  color: var(--rt-ink);
  font-size: 0.875rem;
  font-weight: 600;
}
.other-captions > summary {
  width: fit-content;
  cursor: pointer;
  color: var(--rt-ink-3);
  font-size: 0.75rem;
}
@media (max-width: 560px) {
  .face-panels {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: repeat(2, minmax(0, 1fr));
  }
}
</style>
