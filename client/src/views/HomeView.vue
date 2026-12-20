<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  ArrowDownToLine,
  ArrowRight,
  ArrowUpRight,
  Check,
  CircleCheck,
  CloudOff,
  File,
  Laptop,
  Link2,
  Plus,
  QrCode,
  ShieldCheck,
  Smartphone,
  Tablet,
  Upload,
  X,
} from 'lucide-vue-next'
import QRCode from 'qrcode'
import { language, t } from '../locales'
import { directSave } from '../services/receive'
import { useZDrop } from '../stores/z-drop'

const store = useZDrop()
const picker = ref<HTMLInputElement>()
const nameInput = ref(store.nickname)
const pairing = ref<HTMLElement>()
const drag = ref(false)
const now = ref(Date.now())
const qr = ref('')
const code = ref('')
const copied = ref(false)
const copyFailed = ref(false)
const joinToken = ref('')
let clock: ReturnType<typeof setInterval>
let copyTimer: ReturnType<typeof setTimeout>
const href = computed(() =>
  store.invite ? `${location.origin}/#pair=${store.invite.token}` : '',
)
const countdown = computed(() => {
  const seconds = Math.max(
    0,
    Math.ceil(((store.invite?.expires || 0) - now.value) / 1000),
  )
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
})
const deviceIcons = {
  phone: Smartphone,
  tablet: Tablet,
  desktop: Laptop,
  unknown: Link2,
}
const features = [
  { icon: ShieldCheck, title: 'privateTitle', body: 'privateText' },
  { icon: Smartphone, title: 'crossTitle', body: 'crossText' },
  { icon: CloudOff, title: 'storageTitle', body: 'storageText' },
] as const
const newest = computed(() =>
  store.transfers.find(
    (row) =>
      row.direction === 'receive' &&
      ['offered', 'preparing'].includes(row.status),
  ),
)
const codeDisplay = computed(() =>
  store.invite?.code.replace(/^(\d{3})(\d{3})$/, '$1 $2'),
)

function readInviteLink() {
  const token = location.hash.match(/^#pair=([\w-]{32})$/)?.[1]
  if (token) {
    history.replaceState(history.state, '', location.pathname + location.search)
    joinToken.value = token
  }
}

onMounted(() => {
  clock = setInterval(() => {
    now.value = Date.now()
  }, 1000)
  window.addEventListener('hashchange', readInviteLink)
  readInviteLink()
})
onUnmounted(() => {
  clearInterval(clock)
  clearTimeout(copyTimer)
  window.removeEventListener('hashchange', readInviteLink)
})
watch([joinToken, () => store.online], ([token, online]) => {
  if (token && online) {
    joinToken.value = ''
    void store.start('join', token)
  }
})
watch(href, async (url, _previous, cleanup) => {
  qr.value = ''
  copied.value = false
  copyFailed.value = false
  if (!url) return
  let current = true
  cleanup(() => {
    current = false
  })
  try {
    const output = await QRCode.toDataURL(url, {
      width: 260,
      margin: 2,
      errorCorrectionLevel: 'M',
    })
    if (current) qr.value = output
  } catch {
    if (current) qr.value = ''
  }
})

function formatBytes(value: number) {
  if (!value) return '0 B'
  const labels = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  const exponent = Math.min(
    labels.length - 1,
    Math.max(0, Math.floor(Math.log(value) / Math.log(1024))),
  )
  return `${new Intl.NumberFormat(language.value, { maximumFractionDigits: 1 }).format(value / 1024 ** exponent)} ${labels[exponent]}`
}

function eta(secs: number) {
  return secs >= 3600
    ? `${Math.ceil(secs / 3600)} ${t('hours')}`
    : secs >= 60
      ? `${Math.ceil(secs / 60)} ${t('minutes')}`
      : `${secs} ${t('seconds')}`
}

function choose(event: Event) {
  const input = event.target as HTMLInputElement
  if (input.files && !store.sending) store.add(input.files)
  input.value = ''
}

function drop(event: DragEvent) {
  drag.value = false
  if (event.dataTransfer?.files.length && !store.sending)
    store.add(event.dataTransfer.files)
}

function leaveDropZone(event: DragEvent) {
  const next = event.relatedTarget
  if (
    !(next instanceof Node) ||
    !(event.currentTarget as HTMLElement).contains(next)
  )
    drag.value = false
}

function focusPair() {
  pairing.value?.focus()
  pairing.value?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
}

async function copy() {
  try {
    await navigator.clipboard.writeText(href.value)
    copied.value = true
    clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copied.value = false
    }, 1800)
  } catch {
    copyFailed.value = true
  }
}

function inputCode(event: Event) {
  const field = event.target as HTMLInputElement
  const raw = field.value.replace(/\D/g, '').slice(0, 6)
  field.value = raw
  code.value = raw
}
</script>

<template>
  <section class="hero">
    <div class="container hero-content">
      <h1>
        {{ t('heroA') }}<br /><span>{{ t('heroB') }}</span>
      </h1>
      <p>{{ t('subtitle') }}</p>
      <div class="hero-actions">
        <button
          class="button primary"
          type="button"
          :disabled="store.sending"
          @click="picker?.click()"
        >
          <Upload :size="17" />{{ t('send') }}
        </button>
        <button class="button secondary" type="button" @click="focusPair">
          <Link2 :size="18" />{{ t('connect') }}
        </button>
      </div>
    </div>
  </section>
  <div class="container workspace">
    <div class="workspace-heading">
      <h2>{{ t('transfer') }}</h2>
      <span v-if="store.online" class="online"><i></i>{{ t('online') }}</span>
    </div>
    <p v-if="store.notice || !store.supported" class="feedback" role="status">
      {{ t(store.notice || 'insecure') }}
    </p>

    <div class="panel-grid">
      <section class="surface files-panel" :aria-label="t('send')">
        <input
          ref="picker"
          class="sr-only"
          tabindex="-1"
          type="file"
          multiple
          :aria-label="t('pick')"
          @change="choose"
        />
        <div
          class="drop-zone"
          :class="{ dragging: drag }"
          @dragover.prevent="drag = true"
          @dragleave="leaveDropZone"
          @drop.prevent="drop"
        >
          <div class="upload-icon">
            <Upload :size="28" :stroke-width="1.7" />
          </div>
          <h3>{{ t('drop') }}</h3>
          <p>{{ t('any') }}</p>
          <button
            class="button soft"
            type="button"
            :disabled="store.sending"
            @click="picker?.click()"
          >
            <Plus :size="18" /> {{ t('pick') }}
          </button>
        </div>
        <div v-if="store.queue.length" class="queue">
          <h3>{{ t('queuedForSend') }}</h3>
          <ul>
            <li v-for="item in store.queue" :key="item.id">
              <File :size="18" />
              <span class="filename">{{ item.file.name }}</span>
              <small>{{ formatBytes(item.file.size) }}</small>
              <button
                class="icon-btn"
                type="button"
                :aria-label="t('remove')"
                :disabled="store.sending"
                @click="store.remove(item.id)"
              >
                <X :size="16" />
              </button>
            </li>
          </ul>
          <button
            v-if="store.stage === 'ready'"
            class="button primary"
            type="button"
            :disabled="store.isBusy"
            @click="store.send()"
          >
            {{ t('start') }} <ArrowRight :size="17" />
          </button>
          <p v-else class="small-note">{{ t('queueHelp') }}</p>
        </div>
      </section>

      <section
        ref="pairing"
        tabindex="-1"
        class="surface pairing-panel"
        :aria-label="t('pairTitle')"
      >
        <div class="pair-heading">
          <div class="pair-icon"><QrCode :size="21" :stroke-width="1.8" /></div>
          <div>
            <h3>{{ t('pairTitle') }}</h3>
            <p>{{ t('pairLead') }}</p>
          </div>
        </div>
        <template v-if="store.stage === 'idle'">
          <button
            class="button create-code"
            type="button"
            :disabled="store.pendingAction || !store.supported"
            @click="store.start('host')"
          >
            <QrCode :size="17" />{{
              t(store.pendingAction ? 'creating' : 'create')
            }}<ArrowUpRight :size="16" class="push" />
          </button>
          <form class="code-form" @submit.prevent="store.start('join', code)">
            <label for="join-code">{{ t('joinTitle') }}</label>
            <div class="code-row">
              <input
                id="join-code"
                :value="code"
                inputmode="numeric"
                autocomplete="off"
                placeholder="000 000"
                :aria-label="t('codeLabel')"
                @input="inputCode"
              />
              <button
                class="button secondary"
                :disabled="
                  code.length !== 6 || !store.supported || store.pendingAction
                "
              >
                {{ t('join') }} <ArrowRight :size="15" />
              </button>
            </div>
          </form>
          <label class="device-input"
            ><Laptop :size="15" /><span class="sr-only">{{
              t('nickname')
            }}</span>
            <input
              v-model="nameInput"
              maxlength="60"
              :placeholder="t('nicknamePlaceholder')"
              @change="store.rename(nameInput)"
            />
          </label>
        </template>
        <div
          v-else-if="store.stage === 'invite' && store.invite"
          class="invite"
        >
          <img v-if="qr" :src="qr" width="148" height="148" :alt="t('qrAlt')" />
          <span class="short-code">{{ codeDisplay }}</span>
          <small>{{ t('expires') }} {{ countdown }}</small>
          <button class="button soft" type="button" @click="copy">
            <Check v-if="copied" :size="17" /><Link2 v-else :size="17" />{{
              t(copied ? 'copied' : 'copy')
            }}
          </button>
          <label v-if="copyFailed" class="manual-link">
            {{ t('copyFailed')
            }}<input
              :value="href"
              :aria-label="t('linkLabel')"
              readonly
              @focus="($event.target as HTMLInputElement).select()"
            />
          </label>
          <div v-if="store.incoming" class="connection-request" role="status">
            <strong>{{ t('pairRequest') }}</strong>
            <component
              :is="deviceIcons[store.incoming.device.kind]"
              :size="18"
            />
            <span>{{ store.incoming.device.name }}</span>
            <small>{{
              [store.incoming.device.os, store.incoming.device.browser]
                .filter(Boolean)
                .join(' · ') || t('unknownDevice')
            }}</small>
            <div class="inline-actions">
              <button
                class="button primary"
                type="button"
                :disabled="store.pendingAction"
                @click="store.decide(true)"
              >
                {{ t('accept') }}
              </button>
              <button
                class="button secondary"
                type="button"
                :disabled="store.pendingAction"
                @click="store.decide(false)"
              >
                {{ t('decline') }}
              </button>
            </div>
          </div>
          <button class="text-btn" type="button" @click="store.leave()">
            {{ t('cancel') }}
          </button>
        </div>
        <div v-else class="paired" role="status">
          <div v-if="store.peer" class="peer-card">
            <component :is="deviceIcons[store.peer.kind]" :size="22" />
            <div>
              <strong>{{ store.peer.name }}</strong><small>{{
                [store.peer.os, store.peer.browser]
                  .filter(Boolean)
                  .join(' · ') || t('unknownDevice')
              }}</small>
            </div>
          </div>
          <p>
            <CircleCheck v-if="store.stage === 'ready'" :size="17" />{{
              t(
                store.stage === 'ready'
                  ? 'ready'
                  : store.stage === 'connecting'
                    ? 'connecting'
                    : 'pending',
              )
            }}
          </p>
          <small v-if="store.route">{{ t(store.route) }}</small>
          <button class="text-btn" type="button" @click="store.leave()">
            {{ t(store.stage === 'ready' ? 'leave' : 'cancel') }}
          </button>
        </div>
      </section>
    </div>

    <div v-if="newest" class="surface receiving" role="status">
      <div>
        <strong>{{ newest.name }}</strong>
        <p>{{ formatBytes(newest.size) }} · {{ t(newest.status) }}</p>
      </div>
      <div class="inline-actions">
        <button
          class="button primary"
          type="button"
          :disabled="newest.status === 'preparing'"
          @click="store.accept(newest.id, false)"
        >
          {{ t('receive') }}
        </button>
        <button
          v-if="directSave"
          class="button secondary"
          type="button"
          :disabled="newest.status === 'preparing'"
          @click="store.accept(newest.id, true)"
        >
          {{ t('saveTo') }}
        </button>
        <button
          class="button secondary"
          type="button"
          @click="store.decline(newest.id)"
        >
          {{ t('decline') }}
        </button>
      </div>
    </div>

    <section v-if="store.transfers.length" class="surface history">
      <div class="workspace-heading">
        <h2>{{ t('results') }}</h2>
        <button
          class="text-btn"
          type="button"
          :disabled="
            !store.transfers.some(
              (row) => row.status === 'complete' || row.status === 'failed',
            )
          "
          @click="store.clear()"
        >
          {{ t('clear') }}
        </button>
      </div>
      <article
        v-for="row in store.transfers"
        :key="row.id"
        class="transfer-item"
      >
        <div class="transfer-name">
          <File :size="18" /><strong class="filename">{{ row.name }}</strong
          ><small>{{
            t(row.direction === 'send' ? 'sendDirection' : 'receiveDirection')
          }}</small>
        </div>
        <progress
          v-if="row.status !== 'failed'"
          :aria-label="row.name"
          :value="row.bytes || (row.status === 'complete' ? 1 : 0)"
          :max="row.size || 1"
        ></progress>
        <div class="metrics">
          <span
            >{{ formatBytes(row.bytes) }} / {{ formatBytes(row.size) }} ·
            {{
              row.size
                ? Math.floor(100 * (row.bytes / row.size))
                : row.status === 'complete'
                  ? 100
                  : 0
            }}%</span
          >
          <span v-if="row.rate && row.status === 'moving'"
            >{{ formatBytes(row.rate) }}/s ·
            {{ eta(Math.ceil((row.size - row.bytes) / row.rate)) }}</span
          >
          <span :class="{ success: row.status === 'complete' }">{{
            t(row.reason || row.status)
          }}</span>
        </div>
        <div class="inline-actions">
          <a
            v-if="row.url"
            class="button soft"
            :href="row.url"
            :download="row.name"
            ><ArrowDownToLine :size="17" />{{ t('save') }}</a
          >
          <button
            v-if="
              row.direction === 'send' &&
              (row.status === 'moving' || row.status === 'paused')
            "
            type="button"
            class="text-btn"
            @click="store.pause(row.id)"
          >
            {{ t(row.status === 'paused' ? 'resume' : 'pause') }}
          </button>
          <button
            v-if="
              ['moving', 'paused'].includes(row.status) ||
              (row.direction === 'send' && row.status === 'offered')
            "
            type="button"
            class="text-btn"
            @click="store.cancel(row.id)"
          >
            {{ t('cancel') }}
          </button>
        </div>
      </article>
      <p v-if="store.isBusy" class="small-note">{{ t('keepOpen') }}</p>
    </section>
    <section class="benefits" :aria-label="t('features')">
      <article v-for="feature in features" :key="feature.title">
        <component :is="feature.icon" :size="22" :stroke-width="1.8" />
        <div>
          <h3>{{ t(feature.title) }}</h3>
          <p>{{ t(feature.body) }}</p>
        </div>
      </article>
    </section>
  </div>
</template>
