<script setup lang="ts">
import { computed, ref, h, watch, onUnmounted } from 'vue';
import { NButton, NModal, NInput, NDropdown, NTooltip, NProgress, NSelect, NSwitch } from 'naive-ui';
import type { DropdownMixedOption } from 'naive-ui/es/dropdown/src/interface';
import { Settings, Trash2, Archive, Library, Eraser, LoaderCircle, TriangleAlert, MoreHorizontal, Mic, MonitorSpeaker, Square, RefreshCw, X, AArrowDown, AArrowUp, Sun, Moon, SunMoon } from '@lucide/vue';
import { useI18n } from 'vue-i18n';
import { getAsrModel, getTranslationModel, UI_LANGS, asrModelsFor, DEFAULT_ASR_MODEL_ID, type AsrLang, type ArchiveLibrary } from '@rt/core';
import { missingTranslationDownload } from '../composables/translationDownload';
import { LANG_LABELS } from '../components/settings/form';
import { settings, saveSettings, stepFontSize, fontAtMin, fontAtMax, cycleTheme, themePref } from '../composables/useSettings';
import {
  lines,
  recordingIds,
  partial,
  stablePartial,
  draftLine,
  recording,
  modelLoading,
  errorText,
  errorCode,
  recordBusy,
  toggleRecording,
  deleteTranscript,
  undoDelete,
  dismissUndo,
  canUndoDelete,
  lastArchivedAt,
  translationLoading,
  translationError,
  translationErrorDetail,
  translationBackend,
  translationNotice,
} from '../composables/useTranscription';
import AudioLevelMeter from '../components/AudioLevelMeter.vue';
import TranscriptList from '../components/TranscriptList.vue';
import ModelDownloadModal from '../components/ModelDownloadModal.vue';
import StatusBanner from '../components/StatusBanner.vue';
import {
  type DownloadTask,
  startDownloads,
  onDownloadDone,
  isDownloading,
  percentOf,
  downloadEntry,
} from '../composables/useModelDownloads';
import { archiveSession, foldersEnabled as archiveFoldersEnabled, suggestArchiveName } from '../composables/useSessionArchive';
import { recoveryOffer, restoreRecovery, discardRecovery } from '../composables/useRecovery';
import { onShortcutAction } from '../composables/useShortcuts';
import { fmtHourMinute } from '../utils/datetime';
import { archiveErrorKey } from '../utils/archiveError';
import { micDeniedDescKey, micSettingsOpener } from '../utils/micPermission';
import { bridge } from '../bridge';
import { isConversationWindow } from '../utils/window';

const { t } = useI18n();
const emit = defineEmits<{ 'open-settings': []; 'open-archive': [] }>();

declare const __INTERNAL_BUILD__: boolean;
const internalBuild = typeof __INTERNAL_BUILD__ !== 'undefined' && __INTERNAL_BUILD__;
const languageSaving = ref(false);
const supportsFaceToFace = bridge().platform === 'macos';
const conversationPreview = supportsFaceToFace && isConversationWindow();
const faceToFace = computed(() => supportsFaceToFace && settings.value?.faceToFace === true);

async function toggleFaceToFace(): Promise<void> {
  const current = settings.value;
  if (!current || headerLocked.value || preparing.value || awaitingRecord.value) return;
  languageSaving.value = true;
  try {
    await saveSettings({ faceToFace: !faceToFace.value });
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : String(error);
  } finally {
    languageSaving.value = false;
  }
}
const primaryLanguageOptions = computed(() => [
  { label: t('settings.asrLanguageAuto'), value: 'auto' },
  ...UI_LANGS.map((lang) => ({ label: LANG_LABELS[lang], value: lang })),
]);
async function selectPrimaryLanguage(language: AsrLang): Promise<void> {
  const current = settings.value;
  if (!current || faceToFace.value || headerLocked.value || current.asr.language === language) return;
  languageSaving.value = true;
  try {
    const compatible = asrModelsFor(language, bridge().platform).some((model) => model.id === current.asr.model);
    await saveSettings({ asr: { language, model: compatible ? current.asr.model : DEFAULT_ASR_MODEL_ID } });
  } catch (error) {
    console.error('[settings:primary-language]', error);
  } finally {
    languageSaving.value = false;
  }
}

// 仅已定稿记录才算"有内容可清"：实时 partial 是瞬时的，清它没意义（归档也只存 lines）
const hasContent = computed(() => lines.length > 0 || recordingIds.length > 0);

// 删除是破坏性操作：危险色、放在菜单最后并与其它项隔开
const DANGER = 'var(--rt-live)';
const deleteOption = (disabled = false): DropdownMixedOption => ({
  key: 'delete',
  label: t('archive.delete'),
  icon: () => h(Trash2, { size: 16, color: disabled ? undefined : DANGER }),
  props: disabled ? undefined : { style: { color: DANGER } },
  disabled,
});

// 清空前确认；确认后仍可在 8 秒内撤销（被删的行暂存在内存快照里）
const clearConfirmOpen = ref(false);
const clearCancelBtn = ref<{ $el: HTMLElement } | null>(null);
function requestClear(): void {
  if (hasContent.value) clearConfirmOpen.value = true;
}
function confirmClear(): void {
  clearConfirmOpen.value = false;
  deleteTranscript();
}
function archiveInsteadOfClear(): void {
  clearConfirmOpen.value = false;
  void openArchiveModal();
}

const UNDO_MS = 8000;
let undoTimer: ReturnType<typeof setTimeout> | undefined;
watch(canUndoDelete, (open) => {
  clearTimeout(undoTimer);
  if (open) undoTimer = setTimeout(dismissUndo, UNDO_MS);
}, { immediate: true });
onUnmounted(() => clearTimeout(undoTimer));

const archiveModalOpen = ref(false);
const archiveName = ref('');
const archiveSaving = ref(false);
const archiveError = ref('');
const archiveFolder = ref<string | null>(null);
const archiveLibrary = ref<ArchiveLibrary>({ folders: [], lastFolderId: null });
const foldersEnabled = archiveFoldersEnabled();
const archiveFolderOptions = computed(() => [{ label: t('archive.unfiled'), value: '' }, ...archiveLibrary.value.folders.map((f) => ({ label: f.name, value: f.id }))]);

async function openArchiveModal(): Promise<void> {
  archiveError.value = '';
  if (foldersEnabled) {
    try {
      archiveLibrary.value = await bridge().getArchiveLibrary!();
      archiveFolder.value = archiveLibrary.value.lastFolderId;
    } catch (error) {
      showLocalError(t(archiveErrorKey(error, 'archive.operationFailed')), openArchiveModal);
      console.error('[archive:library]', error);
      return;
    }
  }
  archiveName.value = await suggestArchiveName();
  archiveModalOpen.value = true;
}

async function confirmArchive(): Promise<void> {
  if (archiveSaving.value) return;
  archiveSaving.value = true;
  archiveError.value = '';
  try {
    await archiveSession(archiveName.value, archiveFolder.value);
    archiveModalOpen.value = false;
  } catch (error) {
    archiveError.value = t(archiveErrorKey(error, 'archive.operationFailed'));
    console.error('[archive:save]', error);
  } finally {
    archiveSaving.value = false;
  }
}

// 顶栏归档状态：有定稿行即「未归档」（归档成功会清空主页）；刚归档完则显示「已归档 · HH:mm」。
const archivedLabel = computed(() =>
  !hasContent.value && !recording.value && lastArchivedAt.value !== null
    ? t('main.archivedAt', { time: fmtHourMinute(lastArchivedAt.value) })
    : '',
);

// 停止录音后的提示条：非阻塞，可「稍后」收起；再次开始录音、归档或清空后自动消失。
const stopNoticeOpen = ref(false);
watch(recording, (live, wasLive) => {
  stopNoticeOpen.value = !live && !!wasLive && hasContent.value;
});
const showStopNotice = computed(() => stopNoticeOpen.value && hasContent.value && !recording.value);

// 主页与设置共享翻译开关。
const translateOn = computed<boolean>(() => settings.value?.translation.enabled ?? false);
const translationSaving = ref(false);
const translationDownloadOpen = ref(false);
const translationDownloadTasks = ref<DownloadTask[]>([]);
async function toggleTranslation(enabled: boolean): Promise<void> {
  if (!settings.value || translationSaving.value || recordBusy.value || awaitingRecord.value) return;
  translationSaving.value = true;
  try {
    const base = settings.value;
    if (enabled && recording.value && bridge().platform === 'macos') {
      const missing = await missingTranslationDownload(base.translation.engine);
      if (missing.length) {
        showLocalError(t('settings.prepareTranslationWhileRecording'), () => emit('open-settings'));
        return;
      }
    }
    await saveSettings({ translation: { enabled } });
    if (enabled) {
      translationDownloadTasks.value = await missingTranslationDownload(base.translation.engine);
      translationDownloadOpen.value = translationDownloadTasks.value.length > 0;
    }
  } catch (error) {
    showLocalError(String((error as Error).message || error), () => { void toggleTranslation(enabled); });
    console.error('[main:translation]', error);
  } finally {
    translationSaving.value = false;
  }
}
const windowsHost = bridge().platform === 'windows';
// 麦克风被拒：按端说明去哪里开启；宿主能打开设置时才给「打开设置」按钮（Web 打不开）
const micDeniedDesc = micDeniedDescKey(bridge().platform);
const canOpenMicSettings = micSettingsOpener(bridge()) !== null;

// 错误显示：有稳定错误码时用本地化文案，无码回退宿主原文（自由文本，可能非界面语言）
const errorDisplay = computed(() =>
  errorCode.value ? t(`errors.${errorCode.value}`) : errorText.value,
);

// 错误横幅的恢复操作：权限类去系统设置，其余重试。本屏自己报的错（下载、归档库）各自指定重试动作。
// 记下对应的文案：之后被别的错误覆盖时不会沿用旧的重试动作
const errorRetry = ref<{ text: string; run: () => void } | null>(null);
function showLocalError(text: string, retry: () => void): void {
  errorText.value = text;
  errorCode.value = null;
  errorRetry.value = { text, run: retry };
}
function dismissError(): void {
  errorText.value = '';
  errorCode.value = null;
}
const errorAction = computed<{ label: string; run: () => void } | null>(() => {
  const code = errorCode.value;
  if (code === 'mic-permission') {
    if (canOpenMicSettings) return { label: t('mic.openSettings'), run: openMicSettings };
    if (recording.value || recordBusy.value) return null;
    return { label: t('download.retry'), run: () => void onRecordClick() };
  }
  if (code === 'system-audio-permission') {
    return bridge().openSystemAudioSettings ? { label: t('mic.openSettings'), run: openSysAudioSettings } : null;
  }
  const retry = errorRetry.value;
  if (!code && retry?.text === errorText.value) return { label: t('download.retry'), run: retry.run };
  // 识别 / 采集类错误：录音已停，重试即重新开始
  if (recording.value || recordBusy.value) return null;
  return { label: t('download.retry'), run: () => void onRecordClick() };
});
function runErrorAction(): void {
  const action = errorAction.value;
  dismissError();
  action?.run();
}

// 强制更新入口仅在桥接提供该能力时显示（目前只有 Web PWA 实现，原生端无此项）。
// setup 时 bridge 已由 mountApp 注入，可同步判定。
const canForceUpdate = typeof bridge().forceUpdateApp === 'function';

// 顶栏内联的模型加载状态：识别/翻译的加载收敛到同一处（不插入内容行、零布局位移）。
// 多项同时加载时顶栏只显示合并文案，具体项放 tooltip。
const loadingItems = computed<string[]>(() => {
  const items: string[] = [];
  if (modelLoading.value) items.push(t('status.loadingModel'));
  // 翻译引擎装载中（下载进度另在下载弹窗展示，此处只表达装载入内存）。
  if (translateOn.value && translationLoading.value) items.push(t('status.transLoading'));
  return items;
});
const loadingSummary = computed(() =>
  loadingItems.value.length > 1 ? t('status.preparing') : (loadingItems.value[0] ?? ''),
);

// 录音进行中（含启停在途）：音源、识别语言、清空、归档和归档页禁用；设置页按字段锁定。
// 只改显示的字号与主题不打断会话，录音中仍可用。
const headerLocked = computed(() => recording.value || recordBusy.value || languageSaving.value || archiveSaving.value);
const settingsLocked = computed(() => recordBusy.value || languageSaving.value || archiveSaving.value || awaitingRecord.value || preparing.value);
// 被锁按钮的提示里说明原因
function lockedTip(label: string): string {
  return headerLocked.value && recording.value ? `${label} · ${t('main.lockedWhileRecording')}` : label;
}

const THEME_ICON = { light: Sun, dark: Moon, system: SunMoon } as const;
const THEME_LABEL = { light: 'main.themeLight', dark: 'main.themeDark', system: 'main.themeSystem' } as const;
const themeTitle = computed(() => `${t('main.theme')}: ${t(THEME_LABEL[themePref.value])}`);

// 音源开关：仅当桥接声明支持系统音频时才显示（macOS）。切换即持久化。
const supportsSystemAudio = bridge().audioSources?.includes('system') ?? false;
const audioSourceTitle = computed(() =>
  settings.value?.audioSource === 'system' ? t('main.audioSourceSystem') : t('main.audioSourceMic'),
);
function toggleAudioSource(): void {
  const s = settings.value;
  if (!s || headerLocked.value || faceToFace.value) return;
  void saveSettings({ audioSource: s.audioSource === 'system' ? 'mic' : 'system' });
}

// 移动端「...」溢出菜单（翻译开/关由设置的「翻译模型」选择控制，此处不再有翻译项）
const mobileMenuOptions = computed<DropdownMixedOption[]>(() => [
  { key: 'font-smaller', label: t('main.fontSmaller'), icon: () => h(AArrowDown, { size: 16 }), disabled: fontAtMin.value },
  { key: 'font-larger', label: t('main.fontLarger'), icon: () => h(AArrowUp, { size: 16 }), disabled: fontAtMax.value },
  { key: 'theme', label: themeTitle.value, icon: () => h(THEME_ICON[themePref.value], { size: 16 }) },
  { type: 'divider', key: 'd-view' },
  ...(supportsSystemAudio
    ? ([
        {
          key: 'audio-source',
          label: audioSourceTitle.value,
          icon: () => h(settings.value?.audioSource === 'system' ? MonitorSpeaker : Mic, { size: 16 }),
          disabled: headerLocked.value || faceToFace.value,
        },
        { type: 'divider', key: 'd0' },
      ] satisfies DropdownMixedOption[])
    : []),
  { key: 'archive', label: t('main.archive'), icon: () => h(Archive, { size: 16 }), disabled: !hasContent.value || headerLocked.value },
  { type: 'divider', key: 'd3' },
  { key: 'view-archive', label: t('main.viewArchives'), icon: () => h(Library, { size: 16 }), disabled: headerLocked.value },
  { key: 'settings', label: t('main.settings'), icon: () => h(Settings, { size: 16 }), disabled: settingsLocked.value },
  ...(canForceUpdate
    ? ([
        { type: 'divider', key: 'd4' },
        { key: 'force-update', label: t('main.forceUpdate'), icon: () => h(RefreshCw, { size: 16 }), disabled: headerLocked.value },
      ] satisfies DropdownMixedOption[])
    : []),
  { type: 'divider', key: 'd5' },
  deleteOption(!hasContent.value || headerLocked.value),
]);

function onMobileMenuSelect(key: string): void {
  switch (key) {
    case 'font-smaller':
      stepFontSize(-1);
      break;
    case 'font-larger':
      stepFontSize(1);
      break;
    case 'theme':
      cycleTheme();
      break;
    case 'audio-source':
      toggleAudioSource();
      break;
    case 'archive':
      void openArchiveModal();
      break;
    case 'delete':
      requestClear();
      break;
    case 'view-archive':
      emit('open-archive');
      break;
    case 'settings':
      if (settingsLocked.value) return;
      emit('open-settings');
      break;
    case 'force-update':
      // 注销 SW、清应用外壳缓存并整页重载（模型缓存保留），随后页面即以最新资源启动。
      void bridge().forceUpdateApp?.();
      break;
  }
}

// 仅 ASR 模型加载属于"软件未就绪"：显示进度条并禁用录音。
// 翻译模型加载/下载是可选项，只在翻译开关旁提示，不挡录音。
const preparing = computed(() => modelLoading.value);

// 麦克风权限弹窗：''=不显示；'ask'=首次说明；'denied'=已拒绝去设置
const micModal = ref<'' | 'ask' | 'denied'>('');
const showMicModal = computed({
  get: () => micModal.value !== '',
  set: (v: boolean) => {
    if (!v) micModal.value = '';
  },
});

// 按需下载：确认弹窗仅征询体积，确认后转后台下载；主屏进「等待下载」态显示进度、可终止本次录音
// （下载后台继续）；所等模型全部下完自动开始录音。
const downloadModalOpen = ref(false);
const downloadTasks = ref<DownloadTask[]>([]); // 确认弹窗里展示 + 待启动的新下载任务
const pendingTasks = ref<DownloadTask[]>([]); // 本次录音要等待的全部缺失模型（含已在后台下的）

// 等待下载态：用户点了录音、模型正在（后台）下载，主屏显示进度并可终止本次录音。
const awaitingRecord = ref(false);
let offAwaitDone: (() => void) | null = null;

// 汇总当前设置下录音所需但未就绪的模型下载任务。
async function collectMissingTasks(): Promise<DownloadTask[]> {
  const s = settings.value;
  if (!s) return [];
  const tasks: DownloadTask[] = [];
  try {
    const { asrReady } = await bridge().getSetupStatus(s.asr.model);
    if (!asrReady) {
      const spec = getAsrModel(s.asr.model);
      if (spec) tasks.push({ kind: 'asr', modelId: spec.id, nameKey: spec.nameKey, sizeBytes: spec.approxBytes });
    }
  } catch {
    /* 查询失败不拦截，按已就绪继续 */
  }
  const getTrStatus = bridge().getTranslationSetupStatus;
  const trSpec = s.translation.engine !== 'cloud' ? getTranslationModel(s.translation.engine) : undefined;
  if (s.translation.enabled && trSpec && getTrStatus && bridge().downloadTranslationModel) {
    try {
      const { ready } = await getTrStatus(trSpec.id);
      if (!ready) tasks.push({ kind: 'translation', modelId: trSpec.id, nameKey: trSpec.nameKey, sizeBytes: trSpec.approxDownloadBytes });
    } catch {
      /* 查询失败不拦截，按已就绪继续 */
    }
  }
  return tasks;
}

// 录音按钮：等待下载中→终止本次录音（下载后台续）；录音中→停止；否则汇总缺失模型（有则先下）。
async function onRecordClick(): Promise<void> {
  if (recordBusy.value || awaitingRecord.value) return; // 等待态由进度模态承载，按钮此时不响应
  if (recording.value) {
    toggleRecording();
    return;
  }
  const tasks = await collectMissingTasks();
  if (!tasks.length) {
    await proceedToRecord();
    return;
  }
  // 已在后台下载的不必再确认；仅未开始的需弹确认窗。全部已在下 → 直接进等待（进度模态）。
  const toStart = tasks.filter((tk) => !isDownloading(tk.kind, tk.modelId));
  if (toStart.length) {
    pendingTasks.value = tasks;
    downloadTasks.value = toStart;
    downloadModalOpen.value = true;
    return;
  }
  beginAwait(tasks);
}

// 确认后台下载：启动新任务并进入等待态（等全部所需模型下完自动录音）。
function onDownloadConfirm(toStart: DownloadTask[]): void {
  startDownloads(toStart);
  beginAwait(pendingTasks.value.length ? pendingTasks.value : toStart);
}

// 进入等待态：订阅所等任务的完成——全部成功→自动开始录音；任一失败→退出等待并提示。
function beginAwait(tasks: DownloadTask[]): void {
  const remaining = new Set(tasks.map((tk) => `${tk.kind}:${tk.modelId}`));
  pendingTasks.value = tasks; // 进度模态据此列出所等模型（含「已在后台下」直接进等待的路径）
  awaitingRecord.value = true;
  offAwaitDone?.();
  offAwaitDone = onDownloadDone((task, ok) => {
    if (!awaitingRecord.value) return;
    const k = `${task.kind}:${task.modelId}`;
    if (!remaining.has(k)) return;
    if (!ok) {
      // 失败或被取消：退出等待，提示下载失败（用户可到模型管理重试）。
      stopAwait();
      showLocalError(t('download.failed'), () => void onRecordClick());
      return;
    }
    remaining.delete(k);
    if (remaining.size === 0) {
      stopAwait();
      void proceedToRecord();
    }
  });
}

// 退出等待态（不影响后台下载）。
function stopAwait(): void {
  awaitingRecord.value = false;
  pendingTasks.value = [];
  offAwaitDone?.();
  offAwaitDone = null;
}

// 切屏卸载时反注册等待订阅，避免后台下载完成误触发已离开的录音等待。
onUnmounted(() => offAwaitDone?.());

// 全局快捷键（macOS ⌥⌘R）：和点录音按钮走同一流程（缺模型先确认下载、麦克风说明）；按钮禁用时同样不响应。
onUnmounted(onShortcutAction('toggleRecording', () => {
  if (preparing.value || recordBusy.value || awaitingRecord.value || languageSaving.value) return;
  void onRecordClick();
}));

// 进度模态里每个所等模型的进度：下载中取实时百分比，已下完（仍在等其它模型）显示 100%。
function awaitTaskName(task: DownloadTask): string {
  const spec = task.kind === 'asr' ? getAsrModel(task.modelId) : getTranslationModel(task.modelId);
  return spec ? t(spec.nameKey) : task.modelId;
}
function awaitTaskPercent(task: DownloadTask): number {
  return isDownloading(task.kind, task.modelId) ? percentOf(task.kind, task.modelId) : 100;
}
function awaitTaskIndeterminate(task: DownloadTask): boolean {
  return (
    isDownloading(task.kind, task.modelId) &&
    (downloadEntry(task.kind, task.modelId)?.total ?? 0) === 0
  );
}

// 系统音频权限说明弹窗：CoreAudio Tap 无权限查询 API，无法像麦克风那样按状态分流——
// 「首次说明」用本地持久化标记补齐（本机只提示一次），「已拒绝去设置」在采集报
// system-audio-permission 错误码时事后弹出。
const SYS_AUDIO_PROMPTED_KEY = 'rt.systemAudioPrompted';
const sysAudioModal = ref<'' | 'ask' | 'denied'>('');
const showSysAudioModal = computed({
  get: () => sysAudioModal.value !== '',
  set: (v: boolean) => {
    if (!v) sysAudioModal.value = '';
  },
});
watch(errorCode, (code) => {
  if (code === 'system-audio-permission') sysAudioModal.value = 'denied';
  if (code === 'mic-permission') micModal.value = 'denied';
});

function confirmSysAudio(): void {
  localStorage.setItem(SYS_AUDIO_PROMPTED_KEY, '1');
  sysAudioModal.value = '';
  toggleRecording(); // 此时才触发系统音频录制的系统授权
}

function openSysAudioSettings(): void {
  bridge().openSystemAudioSettings?.();
  sysAudioModal.value = '';
}

// 模型就绪后的权限 + 启动流程。麦克风音源走权限说明流程；系统音源首次先弹说明，
// 之后直接启动（授权由宿主处理，被拒会以 system-audio-permission 错误码回来）。
async function proceedToRecord(): Promise<void> {
  const usesSystem = supportsSystemAudio && settings.value?.audioSource === 'system';
  if (usesSystem) {
    if (!localStorage.getItem(SYS_AUDIO_PROMPTED_KEY)) {
      sysAudioModal.value = 'ask';
      return;
    }
    toggleRecording();
    return;
  }
  let status = 'granted';
  try {
    status = await bridge().getMicStatus();
  } catch {
    /* 查询失败按已授权处理，让系统弹窗兜底 */
  }
  if (status === 'granted') {
    toggleRecording();
  } else if (status === 'denied' || status === 'restricted') {
    micModal.value = 'denied';
  } else {
    micModal.value = 'ask';
  }
}

function confirmMic(): void {
  micModal.value = '';
  toggleRecording(); // 此时才触发系统权限请求
}

function openMicSettings(): void {
  micSettingsOpener(bridge())?.();
  micModal.value = '';
}
</script>

<template>
  <div class="flex h-full flex-col">
    <header v-if="conversationPreview" class="conversation-header">
      <div>
        <h1>{{ t('main.conversationTitle') }}</h1>
        <p v-if="loadingSummary" role="status">{{ loadingSummary }}</p>
        <p v-else-if="translationError" role="alert">{{ translationErrorDetail || t('status.transFailed') }}</p>
        <p v-else>中文 <span aria-hidden="true">↔</span> 日本語</p>
      </div>
      <button
        type="button"
        class="record-btn"
        :class="{ 'is-live': recording }"
        :disabled="preparing || recordBusy || awaitingRecord || downloadModalOpen"
        @click="onRecordClick"
      >
        <LoaderCircle v-if="recordBusy" :size="15" class="animate-spin" />
        <span v-else class="record-glyph" aria-hidden="true" />
        <span>{{ recording ? t('main.stop') : t('main.conversationStart') }}</span>
      </button>
    </header>
    <header v-else class="app-header">
      <div class="flex-1" />

      <!-- 归档状态：有内容即「未归档」（点击归档，录音中锁定）；刚归档完显示时刻 -->
      <button v-if="hasContent" type="button" class="unsaved-btn" :disabled="headerLocked" @click="openArchiveModal">
        <span class="unsaved-dot" aria-hidden="true" />{{ t('main.unsaved') }}
      </button>
      <span v-else-if="archivedLabel" class="archived-label">{{ archivedLabel }}</span>

      <!-- 模型加载状态：顶栏内联，转圈图标 + 文案；hover 看具体加载项 -->
      <n-tooltip v-if="loadingItems.length">
        <template #trigger>
          <div class="flex items-center gap-2 text-xs text-[var(--rt-ink-3)]" role="status">
            <LoaderCircle :size="14" class="animate-spin" aria-hidden="true" />
            <span>{{ loadingSummary }}</span>
          </div>
        </template>
        <div v-for="item in loadingItems" :key="item">{{ item }}</div>
      </n-tooltip>
      <!-- 翻译引擎级错误：同一位置收敛为红色警示图标（行级失败仍在对应行内展示） -->
      <n-tooltip v-else-if="translateOn && translationError">
        <template #trigger>
          <TriangleAlert :size="14" class="text-[var(--rt-live)]" role="img" :aria-label="translationErrorDetail || t('status.transFailed')" />
        </template>
        {{ translationErrorDetail || t('status.transFailed') }}
      </n-tooltip>
      <n-tooltip v-else-if="windowsHost && translateOn && translationBackend">
        <template #trigger>
          <span class="text-xs text-[var(--rt-ink-3)]">
            {{ t(translationBackend === 'cuda' ? 'status.localCuda' : 'status.localCpu') }}
          </span>
        </template>
        {{ translationNotice || t('status.localPrivate') }}
      </n-tooltip>

      <n-button
        v-if="supportsFaceToFace"
        size="small"
        :type="faceToFace ? 'primary' : 'default'"
        :aria-pressed="faceToFace"
        :disabled="headerLocked || preparing || awaitingRecord || translationSaving"
        @click="toggleFaceToFace"
      >{{ t('main.faceToFace') }}</n-button>
      <n-switch
        :value="translateOn"
        :disabled="faceToFace || translationSaving || (recording && bridge().platform !== 'macos') || recordBusy || awaitingRecord || downloadModalOpen"
        :aria-label="t('settings.translationSection')"
        @update:value="toggleTranslation"
      >
        <template #checked>{{ t('settings.translationSection') }}</template>
        <template #unchecked>{{ t('settings.translationSection') }}</template>
      </n-switch>

      <!-- 窄屏隐藏，改用下方「...」菜单与底部圆形录音按钮 -->
      <div class="flex items-center gap-3 max-sm:hidden">
        <!-- 次要操作收进一组图标，和主操作（电平 / 语言 / 录音）之间用细分隔线拉开层级 -->
        <div class="tool-group">
          <!-- 字号与主题只改显示，录音中仍可用 -->
          <n-tooltip>
            <template #trigger>
              <n-button quaternary circle size="small" :disabled="fontAtMin" :aria-label="t('main.fontSmaller')" @click="stepFontSize(-1)">
                <template #icon><AArrowDown :size="17" /></template>
              </n-button>
            </template>
            {{ t('main.fontSmaller') }}
          </n-tooltip>
          <n-tooltip>
            <template #trigger>
              <n-button quaternary circle size="small" :disabled="fontAtMax" :aria-label="t('main.fontLarger')" @click="stepFontSize(1)">
                <template #icon><AArrowUp :size="17" /></template>
              </n-button>
            </template>
            {{ t('main.fontLarger') }}
          </n-tooltip>
          <n-tooltip>
            <template #trigger>
              <n-button quaternary circle size="small" :aria-label="themeTitle" @click="cycleTheme">
                <template #icon><component :is="THEME_ICON[themePref]" :size="17" /></template>
              </n-button>
            </template>
            {{ themeTitle }}
          </n-tooltip>
          <span class="header-divider mx-1.5" aria-hidden="true" />
          <n-tooltip>
            <template #trigger>
              <n-button quaternary circle size="small" :disabled="!hasContent || headerLocked" :aria-label="t('main.archive')" @click="openArchiveModal">
                <template #icon><Archive :size="17" /></template>
              </n-button>
            </template>
            {{ lockedTip(t('main.archive')) }}
          </n-tooltip>
          <!-- 橡皮擦只表示清空：点击弹确认框，确认后 8 秒内可撤销 -->
          <n-tooltip>
            <template #trigger>
              <n-button quaternary circle size="small" :disabled="!hasContent || headerLocked" :aria-label="t('main.clear')" @click="requestClear">
                <template #icon><Eraser :size="17" /></template>
              </n-button>
            </template>
            {{ lockedTip(t('main.clear')) }}
          </n-tooltip>
          <n-tooltip>
            <template #trigger>
              <n-button quaternary circle size="small" :disabled="headerLocked" :aria-label="t('main.viewArchives')" @click="$emit('open-archive')">
                <template #icon><Library :size="17" /></template>
              </n-button>
            </template>
            {{ lockedTip(t('main.viewArchives')) }}
          </n-tooltip>
          <n-tooltip>
            <template #trigger>
              <n-button quaternary circle size="small" :disabled="settingsLocked" :aria-label="t('main.settings')" @click="$emit('open-settings')">
                <template #icon><Settings :size="17" /></template>
              </n-button>
            </template>
            {{ t('main.settings') }}
          </n-tooltip>
          <!-- 音源开关：仅桥接支持系统音频时显示，图标即当前音源，点击切换 -->
          <n-tooltip v-if="supportsSystemAudio">
            <template #trigger>
              <n-button
                quaternary
                circle
                size="small"
                :disabled="headerLocked || faceToFace"
                :aria-label="audioSourceTitle"
                @click="toggleAudioSource"
              >
                <template #icon>
                  <component :is="settings?.audioSource === 'system' ? MonitorSpeaker : Mic" :size="17" />
                </template>
              </n-button>
            </template>
            {{ lockedTip(audioSourceTitle) }}
          </n-tooltip>
        </div>
        <span class="header-divider" aria-hidden="true" />
        <AudioLevelMeter :active="recording" />
        <n-select
          v-if="internalBuild && settings"
          class="w-[168px]"
          size="small"
          :aria-label="t('main.primaryLanguage')"
          :value="settings.asr.language"
          :options="primaryLanguageOptions"
          :disabled="headerLocked || preparing || awaitingRecord || faceToFace"
          @update:value="selectPrimaryLanguage"
        />
        <button
          type="button"
          class="record-btn"
          :class="{ 'is-live': recording }"
          :disabled="preparing || recordBusy || awaitingRecord || languageSaving"
          @click="onRecordClick"
        >
          <LoaderCircle v-if="recordBusy" :size="15" class="animate-spin" />
          <span v-else class="record-glyph" aria-hidden="true" />
          <span>{{ recording ? t('main.stop') : t('main.start') }}</span>
        </button>
      </div>

      <!-- sm:hidden 放在外层 div：Naive 运行时注入的 .n-button{display:inline-flex} 会盖过
           直接加在按钮上的 sm:hidden，故由普通 div 承载响应式隐藏（桌面 ≥640px 隐藏整组）。 -->
      <div class="sm:hidden">
        <!-- 录音中菜单仍可打开（字号、主题），会打断会话的项逐个禁用 -->
        <n-dropdown
          trigger="click"
          placement="bottom-end"
          :options="mobileMenuOptions"
          @select="onMobileMenuSelect"
        >
          <n-button quaternary circle :aria-label="t('main.menu')">
            <template #icon><MoreHorizontal :size="20" /></template>
          </n-button>
        </n-dropdown>
      </div>
    </header>

    <!-- 错误横幅：完整文案 + 恢复操作 + 关闭（替代顶栏截断的小字） -->
    <status-banner
      v-if="errorText"
      :message="errorDisplay"
      :action-label="errorAction?.label"
      @action="runErrorAction"
      @dismiss="dismissError"
    />

    <!-- 上次未归档内容的恢复条：非模态，不挡录音；恢复后放在当前内容之前 -->
    <div v-if="recoveryOffer" class="recovery-bar" role="status">
      <span class="min-w-0">{{ t('main.recoveryNotice', { n: recoveryOffer.lines.length, time: fmtHourMinute(recoveryOffer.savedAt) }) }}</span>
      <div class="flex shrink-0 items-center gap-4">
        <n-button text size="small" @click="discardRecovery">{{ t('main.recoveryDiscard') }}</n-button>
        <n-button text type="primary" size="small" @click="restoreRecovery">{{ t('main.recoveryRestore') }}</n-button>
      </div>
    </div>

    <transcript-list
      :conversation="faceToFace"
      :lines="lines"
      :partial="partial"
      :stable-partial="stablePartial"
      :draft="draftLine"
      :recording="recording"
      :empty-hint="t(faceToFace ? 'main.conversationHint' : 'main.emptyHint')"
      :translate-on="translateOn"
      :source-lang="settings?.asr.language"
      :target-lang="faceToFace ? undefined : settings?.translation.targetLang ?? settings?.nativeLang"
      :announce="settings?.announceCaptions"
    />

    <!-- 停止录音后的未归档提示：不挡操作，可稍后再归档 -->
    <div v-if="showStopNotice && !conversationPreview" class="stop-notice" role="status">
      <span class="min-w-0 truncate">{{ t('main.stopNotice') }}</span>
      <div class="flex shrink-0 items-center gap-4">
        <n-button text size="small" @click="stopNoticeOpen = false">{{ t('main.later') }}</n-button>
        <n-button text type="primary" size="small" @click="openArchiveModal">{{ t('main.archive') }}</n-button>
      </div>
    </div>

    <!-- 清空确认：默认焦点在「取消」，回车不会误删 -->
    <n-modal
      v-model:show="clearConfirmOpen"
      preset="card"
      :title="t('main.clearConfirmTitle')"
      :auto-focus="false"
      style="width: 420px; max-width: 90vw"
      @after-enter="clearCancelBtn?.$el.focus()"
    >
      <p class="text-sm leading-relaxed text-neutral-600 dark:text-neutral-300">{{ t('main.clearConfirmBody') }}</p>
      <template #footer>
        <div class="flex justify-end gap-2">
          <n-button ref="clearCancelBtn" @click="clearConfirmOpen = false">{{ t('archive.cancel') }}</n-button>
          <n-button type="error" @click="confirmClear">{{ t('main.clearConfirmOk') }}</n-button>
          <n-button @click="archiveInsteadOfClear">{{ t('main.clearConfirmArchive') }}</n-button>
        </div>
      </template>
    </n-modal>

    <!-- 清空后的撤销条：8 秒后自动消失，或撤销、关闭、下一次开始录音时收起 -->
    <div v-if="canUndoDelete" class="undo-bar" role="status">
      <span>{{ t('main.deleted') }}</span>
      <button type="button" class="undo-action" @click="undoDelete">{{ t('main.undo') }}</button>
      <button type="button" class="undo-close" :aria-label="t('main.dismiss')" @click="dismissUndo">
        <X :size="14" />
      </button>
    </div>

    <!-- 归档命名弹窗 -->
    <n-modal
      v-model:show="archiveModalOpen"
      preset="card"
      :title="t('archive.modalTitle')"
      :mask-closable="!archiveSaving"
      :closable="!archiveSaving"
      :close-on-esc="!archiveSaving"
      style="width: 420px; max-width: 90vw"
    >
      <div class="mb-1.5 text-xs text-[var(--rt-ink-3)]">{{ t('archive.nameLabel') }}</div>
      <n-input v-model:value="archiveName" autofocus :disabled="archiveSaving" :maxlength="120" @keydown.enter="confirmArchive" />
      <p v-if="foldersEnabled" class="mt-1 text-xs text-[var(--rt-ink-3)]">{{ t('archive.autoTitle') }}</p>
      <template v-if="foldersEnabled">
        <div class="mb-1.5 mt-4 text-xs text-[var(--rt-ink-3)]">{{ t('archive.folder') }}</div>
        <n-select :value="archiveFolder ?? ''" :options="archiveFolderOptions" :disabled="archiveSaving" :aria-label="t('archive.folder')" @update:value="archiveFolder = $event || null" />
      </template>
      <p v-if="archiveError" role="alert" class="mt-2 text-sm text-[var(--rt-live)]">{{ archiveError }}</p>
      <template #footer>
        <div class="flex justify-end gap-2">
          <n-button :disabled="archiveSaving" @click="archiveModalOpen = false">{{ t('archive.cancel') }}</n-button>
          <n-button type="primary" :loading="archiveSaving" :disabled="archiveSaving" @click="confirmArchive">{{ t('archive.save') }}</n-button>
        </div>
      </template>
    </n-modal>

    <!-- 麦克风权限说明弹窗：在触发系统授权前先告知用途 -->
    <n-modal
      v-model:show="showMicModal"
      preset="card"
      :title="micModal === 'denied' ? t('mic.deniedTitle') : t('mic.title')"
      style="width: 420px; max-width: 90vw"
    >
      <p class="text-sm leading-relaxed text-neutral-600 dark:text-neutral-300">
        {{ micModal === 'denied' ? t(micDeniedDesc) : t('mic.desc') }}
      </p>
      <template #footer>
        <div class="flex justify-end gap-2">
          <n-button @click="micModal = ''">{{ t('mic.cancel') }}</n-button>
          <template v-if="micModal === 'denied'">
            <n-button v-if="canOpenMicSettings" type="primary" @click="openMicSettings">
              {{ t('mic.openSettings') }}
            </n-button>
            <n-button v-else type="primary" @click="confirmMic">{{ t('download.retry') }}</n-button>
          </template>
          <n-button v-else type="primary" @click="confirmMic">{{ t('mic.allow') }}</n-button>
        </div>
      </template>
    </n-modal>

    <!-- 系统音频权限弹窗：首次说明（本机一次）/ 被拒后引导去「屏幕与系统音频录制」设置 -->
    <n-modal
      v-model:show="showSysAudioModal"
      preset="card"
      :title="sysAudioModal === 'denied' ? t('sysAudio.deniedTitle') : t('sysAudio.title')"
      style="width: 420px; max-width: 90vw"
    >
      <p class="text-sm leading-relaxed text-neutral-600 dark:text-neutral-300">
        {{ sysAudioModal === 'denied'
          ? t(windowsHost ? 'sysAudio.windowsDeniedDesc' : 'sysAudio.deniedDesc')
          : t(windowsHost ? 'sysAudio.windowsDesc' : 'sysAudio.desc') }}
      </p>
      <template #footer>
        <div class="flex justify-end gap-2">
          <n-button @click="sysAudioModal = ''">{{ t('mic.cancel') }}</n-button>
          <n-button v-if="sysAudioModal === 'denied'" type="primary" @click="openSysAudioSettings">
            {{ t('mic.openSettings') }}
          </n-button>
          <n-button v-else type="primary" @click="confirmSysAudio">{{ t('mic.allow') }}</n-button>
        </div>
      </template>
    </n-modal>

    <model-download-modal
      v-model:show="translationDownloadOpen"
      :tasks="translationDownloadTasks"
      @confirm="startDownloads"
    />
    <!-- 录音前的按需模型下载确认弹窗：确认后转后台下载 + 进等待态，取消则不录音 -->
    <model-download-modal
      v-model:show="downloadModalOpen"
      :tasks="downloadTasks"
      @confirm="onDownloadConfirm"
    />

    <!-- 录音等待下载：进度模态，展示所等模型各自进度；可取消本次录音（下载后台继续）；下完自动开始录音 -->
    <n-modal
      :show="awaitingRecord"
      preset="card"
      :title="t('download.titleDownloading')"
      style="width: 460px; max-width: 90vw"
      :closable="false"
      :mask-closable="false"
      :close-on-esc="false"
    >
      <p class="mb-3 text-sm text-[var(--rt-ink-3)]">{{ t('download.recordWaitDesc') }}</p>
      <div v-for="task in pendingTasks" :key="`${task.kind}:${task.modelId}`" class="mb-3">
        <div class="mb-1 flex items-center justify-between gap-2 text-sm">
          <span class="min-w-0 truncate">{{ awaitTaskName(task) }}</span>
          <span
            v-if="!awaitTaskIndeterminate(task)"
            class="shrink-0 tabular-nums text-[var(--rt-ink-3)]"
          >{{ awaitTaskPercent(task) }}%</span>
        </div>
        <n-progress
          type="line"
          :percentage="awaitTaskPercent(task)"
          :show-indicator="false"
          :height="8"
          :processing="awaitTaskIndeterminate(task)"
        />
      </div>
      <div class="mt-5 flex justify-end">
        <n-button @click="stopAwait">{{ t('download.cancelRecording') }}</n-button>
      </div>
    </n-modal>

    <!-- bottom 计入 safe-area，避开 Home 指示条 -->
    <n-tooltip v-if="!conversationPreview">
      <template #trigger>
        <button
          class="fixed left-1/2 z-20 flex h-16 w-16 -translate-x-1/2 items-center justify-center rounded-full shadow-lg transition-colors disabled:opacity-40 sm:hidden"
          :class="recording ? 'bg-[var(--rt-live-solid)] text-white' : 'bg-[var(--rt-ink)] text-[var(--rt-bg)]'"
          :style="{ bottom: 'calc(env(safe-area-inset-bottom) + 22px)' }"
          :disabled="preparing || recordBusy || awaitingRecord"
          :aria-label="recording ? t('main.stop') : t('main.start')"
          @click="onRecordClick"
        >
          <LoaderCircle v-if="recordBusy" :size="26" class="animate-spin" />
          <component v-else :is="recording ? Square : Mic" :size="26" :fill="recording ? 'currentColor' : 'none'" />
        </button>
      </template>
      {{ recording ? t('main.stop') : t('main.start') }}
    </n-tooltip>
  </div>
</template>

<style scoped>
.conversation-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex: none;
  gap: 16px;
  padding: 18px clamp(18px, 5vw, 42px);
  border-bottom: 1px solid color-mix(in srgb, var(--rt-ink) 12%, transparent);
}
.conversation-header h1 { font-size: 1.2rem; font-weight: 650; margin: 0; }
.conversation-header p { color: var(--rt-ink-3); font-size: 0.85rem; margin: 4px 0 0; }
.conversation-header button { flex: none; }
.app-header {
  display: flex;
  align-items: center;
  gap: 14px;
  min-height: 56px;
  padding: 10px 18px;
  border-bottom: 1px solid var(--rt-line);
}


.tool-group { display: flex; align-items: center; gap: 2px; }
.header-divider { width: 1px; height: 18px; background: var(--rt-line); }

/* 主操作：静止态为墨色实心按钮 + 红色录音圆点；录音中转为红底 + 方形停止符号 */
.record-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 14px 0 12px;
  border: 0;
  border-radius: 999px;
  font: inherit;
  font-size: 13px;
  font-weight: 550;
  white-space: nowrap;
  color: var(--rt-bg);
  background: var(--rt-ink);
  cursor: pointer;
  transition: background-color 0.25s var(--rt-ease), transform 0.12s ease, opacity 0.2s ease, box-shadow 0.25s ease;
}
.record-btn:hover:not(:disabled) { box-shadow: 0 2px 10px rgba(0, 0, 0, 0.12); }
.record-btn:active:not(:disabled) { transform: scale(0.97); }
.record-btn:disabled { opacity: 0.4; cursor: default; }
.record-btn:focus-visible { outline: 2px solid var(--rt-accent); outline-offset: 2px; }
.record-glyph {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--rt-live);
  transition: border-radius 0.25s var(--rt-ease), background-color 0.25s ease;
}
.record-btn.is-live { color: #fff; background: var(--rt-live-solid); }
.record-btn.is-live .record-glyph { border-radius: 2px; background: #fff; }

.unsaved-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--rt-line);
  border-radius: 999px;
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
  color: var(--rt-ink-2);
  background: transparent;
  cursor: pointer;
}
.unsaved-btn:hover:not(:disabled) { color: var(--rt-ink); }
.unsaved-btn:disabled { opacity: 0.5; cursor: default; }
.archived-label { font-size: 12px; white-space: nowrap; color: var(--rt-ink-3); }

.recovery-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 24px;
  border-bottom: 1px solid var(--rt-line);
  font-size: 13px;
  color: var(--rt-ink-2);
}

.stop-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 24px;
  border-top: 1px solid var(--rt-line);
  font-size: 13px;
  color: var(--rt-ink-2);
}
.unsaved-btn:focus-visible { outline: 2px solid var(--rt-accent); outline-offset: 2px; }
.unsaved-dot { width: 6px; height: 6px; border-radius: 50%; background: #e0a43a; }

.undo-bar {
  position: fixed;
  left: 50%;
  bottom: 24px;
  z-index: 30;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 8px 8px 16px;
  border-radius: 999px;
  font-size: 13px;
  white-space: nowrap;
  color: var(--rt-bg);
  background: var(--rt-ink);
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.18);
  transform: translateX(-50%);
}
.undo-action { font: inherit; font-weight: 600; color: inherit; text-decoration: underline; text-underline-offset: 3px; background: none; border: 0; cursor: pointer; }
.undo-close { display: inline-flex; padding: 4px; border: 0; border-radius: 50%; color: inherit; background: none; opacity: 0.7; cursor: pointer; }
.undo-close:hover { opacity: 1; }

@media (max-width: 639px) {
  .app-header { min-height: 52px; padding: 8px 12px 8px 16px; }
  /* 避开底部圆形录音按钮 */
  .undo-bar { bottom: calc(env(safe-area-inset-bottom) + 100px); }
  .recovery-bar { padding: 10px 16px; }
  .stop-notice { margin-bottom: calc(env(safe-area-inset-bottom) + 98px); padding: 10px 16px; }
}
</style>
