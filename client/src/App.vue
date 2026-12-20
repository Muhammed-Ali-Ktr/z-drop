<script setup lang="ts">
import { watchEffect } from 'vue'
import { useRoute } from 'vue-router'
import { Globe2, Moon, Sun } from 'lucide-vue-next'
import { dark, language, t, type Key } from './locales'
import { useZDrop } from './stores/z-drop'
import { clearStaleDownloads } from './services/receive'

const route = useRoute()
const store = useZDrop()
const links = ['how', 'features', 'privacy', 'faq', 'contact'] as const
store.connect()
void clearStaleDownloads()
watchEffect(() => {
  document.title =
    route.name && route.name !== 'home'
      ? `${t(route.name as Key)} · z-drop`
      : `z-drop — ${t('heroA')} ${t('heroB')}`
})
</script>

<template>
  <header class="shell-header">
    <div class="container header-content">
      <RouterLink to="/" class="brand" aria-label="z-drop">
        <img src="/z-drop.svg" alt="" width="36" height="36" /> z-drop<span
          >.</span
        >
      </RouterLink>
      <nav class="main-nav" :aria-label="t('features')">
        <RouterLink
          v-for="page in links.slice(0, 3)"
          :key="page"
          :to="'/' + page"
          >{{ t(page) }}</RouterLink
        >
      </nav>
      <div class="settings">
        <button
          class="icon-btn language"
          type="button"
          :aria-label="t('language')"
          :title="t('language')"
          @click="language = language === 'tr' ? 'en' : 'tr'"
        >
          <Globe2 :size="17" /> {{ language.toUpperCase() }}
        </button>
        <button
          class="icon-btn"
          type="button"
          :aria-label="dark ? t('light') : t('dark')"
          :title="dark ? t('light') : t('dark')"
          @click="dark = !dark"
        >
          <Sun v-if="dark" :size="18" /><Moon v-else :size="18" />
        </button>
      </div>
    </div>
  </header>
  <main>
    <RouterView />
  </main>
  <footer class="container footer">
    <RouterLink to="/" class="brand footer-brand"
      ><img src="/z-drop.svg" width="27" height="27" alt="" /> z-drop<span
        >.</span
      ></RouterLink
    >
    <nav :aria-label="t('home')">
      <RouterLink v-for="page in links" :key="page" :to="'/' + page">{{
        t(page)
      }}</RouterLink>
    </nav>
  </footer>
</template>
