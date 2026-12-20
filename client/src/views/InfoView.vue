<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { ArrowLeft } from 'lucide-vue-next'
import { t, type Key } from '../locales'
const route = useRoute()
const page = computed(() => route.name as Key)
const body = computed(() => (page.value + 'Text') as Key)
const rawEmail = import.meta.env.VITE_CONTACT_EMAIL || ''
const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail) ? rawEmail : ''
</script>

<template>
  <article class="container info">
    <RouterLink class="text-btn" to="/"
      ><ArrowLeft :size="18" /> {{ t('back') }}</RouterLink
    >
    <h1>{{ t(page) }}</h1>
    <p>{{ t(body) }}</p>
    <a
      v-if="page === 'contact' && email"
      class="button primary"
      :href="'mailto:' + email"
      >{{ t('contactEmail') }}</a
    >
  </article>
</template>
