<script setup lang="ts">
import { ref } from 'vue'
import { useSessionStore } from '../stores/session.js'
import SettingsDialog from './SettingsDialog.vue'

/** The signed-in account at the foot of each sidebar, with settings and sign-out. */
const session = useSessionStore()
const showSettingsDialog = ref(false)

async function onLogout(): Promise<void> {
  await session.logout()
  window.location.href = '/login'
}
</script>

<template>
  <div class="sidebar__user">
    <div class="sidebar__username-row">
      <span class="sidebar__avatar">{{ (session.info?.username ?? '?').slice(0, 1).toUpperCase() }}</span>
      <span class="sidebar__username">{{ session.info?.username }}</span>
    </div>
    <div class="sidebar__user-actions">
      <button
        type="button"
        class="btn btn-ghost sidebar__settings-btn"
        :title="$t('settings.title')"
        @click="showSettingsDialog = true"
      >
        <span aria-hidden="true">⚙️</span> {{ $t('settings.title') }}
      </button>
      <button class="btn btn-ghost sidebar__signout" @click="onLogout">{{ $t('common.signOut') }}</button>
    </div>
  </div>

  <SettingsDialog v-if="showSettingsDialog" @close="showSettingsDialog = false" />
</template>

<style scoped>
/* User footer: Exactly matching CalendarView.vue */
.sidebar__user {
  margin-top: auto;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  padding: 0.6rem 0.25rem 0;
  border-top: 1px solid var(--color-border);
  font-size: 0.85rem;
}

.sidebar__username-row {
  display: flex;
  align-items: center;
  gap: 0.55rem;
  width: 100%;
  justify-content: flex-start;
  padding: 0.3rem 0.35rem;
}

.sidebar__avatar {
  width: 1.6rem;
  height: 1.6rem;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: var(--color-primary-soft);
  color: var(--color-primary);
  font-weight: 600;
  font-size: 0.75rem;
}

.sidebar__username {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.85rem;
  color: var(--color-text-muted);
}

.sidebar__user-actions {
  display: flex;
  /* "Sign out" drops to its own row when a translation is too long. */
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
}

.sidebar__settings-btn {
  padding: 0.3rem 0.5rem;
  font-size: 0.78rem;
  flex-shrink: 0;
}

.sidebar__signout {
  padding: 0.3rem 0.5rem;
  font-size: 0.8rem;
  flex-shrink: 0;
  margin-left: auto;
}
</style>
