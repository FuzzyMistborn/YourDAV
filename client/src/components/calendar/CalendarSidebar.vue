<script setup lang="ts">
import type { CalendarObject } from '@yourdav/shared'
import { ref } from 'vue'
import type { QuickAddResult } from '../../lib/quickAdd.js'
import { useEventsStore } from '../../stores/events.js'
import { useCalendarsStore } from '../../stores/calendars.js'
import { useNotificationsStore } from '../../stores/notifications.js'
import { useSettingsStore } from '../../stores/settings.js'
import AppNavSwitcher from '../AppNavSwitcher.vue'
import CalendarList from '../CalendarList.vue'
import ImportDialog from '../ImportDialog.vue'
import MiniMonth from '../MiniMonth.vue'
import QuickAdd from '../QuickAdd.vue'
import SearchBox from '../SearchBox.vue'
import SidebarUser from '../SidebarUser.vue'
import SubscriptionList from '../SubscriptionList.vue'

defineProps<{
  /** Whether there's a calendar a new event could go into. */
  canCreate: boolean
  /** The date the main view shows, for the mini-month to follow. */
  focusDate: string | null
}>()
const emit = defineEmits<{
  newEvent: []
  quickAdd: [result: QuickAddResult]
  navigate: [date: Date]
  searchSelect: [event: CalendarObject]
}>()

const calendarsStore = useCalendarsStore()
const eventsStore = useEventsStore()
const notificationsStore = useNotificationsStore()
const settingsStore = useSettingsStore()

const showImportDialog = ref(false)

function printCalendar(): void {
  window.print()
}

function onImported(): void {
  // ImportDialog closes itself on a fully successful import; after a partial
  // failure it stays open to show its "Imported N of M events" text.
  void eventsStore.reloadLastRange()
}
</script>

<template>
  <aside class="sidebar">
    <AppNavSwitcher />

    <SearchBox @select="emit('searchSelect', $event)" />

    <div class="sidebar__actions">
      <button
        class="btn btn-primary sidebar__new"
        :disabled="!canCreate"
        :title="!canCreate ? $t('calendar.noWritable') : undefined"
        @click="emit('newEvent')"
      >
        <span aria-hidden="true">+</span> {{ $t('calendar.new') }}
      </button>
      <button class="btn btn-secondary sidebar__import" :title="$t('calendar.importTitle')" @click="showImportDialog = true">
        {{ $t('calendar.import') }}
      </button>
      <button
        class="btn btn-secondary sidebar__print"
        :title="$t('calendar.printTitle')"
        @click="printCalendar"
      >
        {{ $t('calendar.print') }}
      </button>
    </div>

    <QuickAdd :disabled="!canCreate" @add="emit('quickAdd', $event)" />

    <MiniMonth
      :first-day="settingsStore.firstDay"
      :focus-date="focusDate"
      @navigate="emit('navigate', $event)"
    />

    <CalendarList />

    <SubscriptionList />

    <button
      v-if="notificationsStore.permission === 'default'"
      type="button"
      class="btn btn-ghost sidebar__reminders-btn"
      @click="notificationsStore.requestPermission()"
    >
      🔔 {{ $t('calendar.enableNotifications') }}
    </button>
    <p v-else-if="notificationsStore.permission === 'denied'" class="sidebar__reminders-note">
      🔕 {{ $t('calendar.notificationsBlocked') }}
    </p>

    <SidebarUser />
  </aside>

  <ImportDialog
    v-if="showImportDialog"
    :calendars="calendarsStore.calendars"
    @imported="onImported"
    @close="showImportDialog = false"
  />
</template>

<style scoped>
.sidebar {
  width: 256px;
  flex-shrink: 0;
  padding: 1.25rem 1rem;
  border-right: 1px solid var(--color-border);
  display: flex;
  flex-direction: column;
  gap: 1.1rem;
  overflow-y: auto;
}
/* Longer translations don't fit on one row, so the buttons wrap. "New" takes
   nearly all the spare width; a button left on its own row fills it. */
.sidebar__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}
.sidebar__new {
  flex: 999 0 auto;
  font-size: 0.88rem;
  padding-inline: 0.7rem;
}
.sidebar__import,
.sidebar__print {
  flex: 1 0 auto;
  font-size: 0.85rem;
  padding: 0.5rem 0.7rem;
}
.sidebar__new span {
  font-size: 1.05rem;
  line-height: 1;
}
.sidebar__reminders-btn {
  font-size: 0.78rem;
  color: var(--color-text-faint);
  justify-content: flex-start;
  padding: 0.3rem 0.25rem;
}
.sidebar__reminders-note {
  margin: 0;
  padding: 0 0.25rem;
  font-size: 0.75rem;
  color: var(--color-text-faint);
}
</style>
