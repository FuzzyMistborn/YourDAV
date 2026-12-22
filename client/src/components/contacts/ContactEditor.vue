<script setup lang="ts">
import type { Contact, ContactInput, LabeledValue, PostalAddress, StructuredName } from '@yourdav/shared'
import { computed, onBeforeUnmount, reactive, ref } from 'vue'
import { ApiRequestError } from '../../api.js'
import type { ContactConflicts } from '../../composables/useContactConflict.js'
import { t } from '../../i18n.js'
import { ADDRESS_TYPES, autoName, EMAIL_TYPES, imageToDataUri, PHONE_TYPES, primaryType, typeName, URL_TYPES } from '../../lib/labels.js'
import { useContactsStore } from '../../stores/contacts.js'
import { useSettingsStore } from '../../stores/settings.js'
import ContactAvatar from '../ContactAvatar.vue'

// Mounted per editing session (the parent keys it), so all state here starts fresh.
const props = defineProps<{ isCreating: boolean; session: number; conflicts: ContactConflicts }>()
const emit = defineEmits<{ close: [] }>()
let gone = false
onBeforeUnmount(() => (gone = true))

const contactsStore = useContactsStore()
const settings = useSettingsStore()

const saving = ref(false)
const saveError = ref<string | null>(null)
const createBookId = ref(props.isCreating ? (contactsStore.createTargetBook?.id ?? '') : '')

// --- Edit/create form ---------------------------------------------------

interface FormState {
  name: StructuredName
  /** Only set when the stored display name differs from the one generated from the name parts. */
  fullName: string
  nickname: string
  org: string
  title: string
  emails: LabeledValue[]
  phones: LabeledValue[]
  urls: LabeledValue[]
  addresses: PostalAddress[]
  birthday: string
  anniversary: string
  notes: string
  categories: string[]
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}

function emptyName(): StructuredName {
  return { family: '', given: '', additional: '', prefix: '', suffix: '' }
}

function emptyAddress(): PostalAddress {
  return { types: ['home'], poBox: '', extended: '', street: '', locality: '', region: '', postalCode: '', country: '' }
}

function emptyForm(): FormState {
  return {
    name: emptyName(),
    fullName: '',
    nickname: '',
    org: '',
    title: '',
    emails: [{ value: '', types: ['work'], pref: false }],
    phones: [{ value: '', types: ['cell'], pref: false }],
    urls: [],
    addresses: [],
    birthday: '',
    anniversary: '',
    notes: '',
    categories: [],
  }
}

function formFrom(c: Contact): FormState {
  return {
    name: { ...emptyName(), ...clone(c.name) },
    fullName: c.fullName !== autoName(c.name, c.org) ? c.fullName : '',
    nickname: c.nickname,
    org: c.org,
    title: c.title,
    emails: clone(c.emails),
    phones: clone(c.phones),
    urls: clone(c.urls),
    addresses: clone(c.addresses),
    birthday: c.birthday,
    anniversary: c.anniversary,
    notes: c.notes,
    categories: [...c.categories],
  }
}

const editingContact = props.isCreating ? null : contactsStore.selectedContact
const form = reactive<FormState>(editingContact ? formFrom(editingContact) : emptyForm())
// undefined = leave the stored photo alone, null = remove it, string = replace it.
const photo = ref<string | null | undefined>(undefined)
const photoError = ref<string | null>(null)
const newCategory = ref('')

const nameMissing = computed(() => !autoName(form.name, form.org) && !form.fullName.trim())
const dateRe = /^(\d{4}-\d{2}-\d{2}|--\d{2}-\d{2})?$/
const dateError = computed(() =>
  dateRe.test(form.birthday.trim()) && dateRe.test(form.anniversary.trim())
    ? null
    : t('contacts.dateFormat'),
)
const categorySuggestions = computed(() =>
  contactsStore.groups.map((g) => g.name).filter((g) => !form.categories.includes(g)),
)

// Preview for the photo picker: the stored photo unless it was removed or replaced.
const previewContact = computed<Contact>(() => {
  const base = editingContact
  return {
    ...(base ?? ({ id: '', addressBookId: '', href: '', etag: '', uid: 'new' } as Contact)),
    fullName: autoName(form.name, form.org) || form.fullName || '?',
    hasPhoto: photo.value === undefined && !!base?.hasPhoto,
  }
})
const previewSrc = computed(() => (typeof photo.value === 'string' ? photo.value : null))
const showRemovePhoto = computed(() => typeof photo.value === 'string' || previewContact.value.hasPhoto)

// Editing a type through the select keeps any extra tokens (e.g. 'voice') so
// an untouched row round-trips as it was stored.
function onType(v: LabeledValue | PostalAddress, known: readonly string[], e: Event): void {
  const picked = (e.target as HTMLSelectElement).value
  const extra = v.types.filter((x) => !known.includes(x))
  v.types = picked ? [picked, ...extra] : extra
}

function addEmail(): void {
  form.emails.push({ value: '', types: ['work'], pref: false })
}
function addPhone(): void {
  form.phones.push({ value: '', types: ['cell'], pref: false })
}
function addUrl(): void {
  form.urls.push({ value: '', types: [], pref: false })
}
function addAddress(): void {
  form.addresses.push(emptyAddress())
}

function addCategory(name = newCategory.value): void {
  for (const part of name.split(',')) {
    const group = part.trim()
    if (group && !form.categories.includes(group)) form.categories.push(group)
  }
  newCategory.value = ''
}

async function onPhoto(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  photoError.value = null
  try {
    photo.value = await imageToDataUri(file)
  } catch (err) {
    photoError.value = err instanceof Error ? err.message : t('contacts.imageFailed')
  }
}

function buildInput(): ContactInput {
  return clone({
    name: form.name,
    fullName: form.fullName.trim() || undefined,
    nickname: form.nickname,
    org: form.org,
    title: form.title,
    emails: form.emails.filter((e) => e.value.trim()),
    phones: form.phones.filter((p) => p.value.trim()),
    urls: form.urls.filter((u) => u.value.trim()),
    addresses: form.addresses.filter((a) =>
      [a.poBox, a.extended, a.street, a.locality, a.region, a.postalCode, a.country].some((x) => x.trim()),
    ),
    birthday: form.birthday.trim(),
    anniversary: form.anniversary.trim(),
    notes: form.notes,
    categories: form.categories,
    ...(photo.value !== undefined ? { photo: photo.value } : {}),
  })
}

async function saveContact(): Promise<void> {
  // Always the contact (and etag) the form was built from: the selection can
  // change underneath an open editor.
  const bookId = editingContact?.addressBookId ?? createBookId.value
  if (!bookId || saving.value || nameMissing.value || dateError.value) return
  addCategory()
  saving.value = true
  saveError.value = null
  try {
    const input = buildInput()
    if (!editingContact) {
      await contactsStore.createContact(bookId, input)
    } else {
      try {
        await contactsStore.updateContact(editingContact, input)
      } catch (err) {
        if (err instanceof ApiRequestError && err.status === 412) {
          await props.conflicts.openConflict({ kind: 'update', contact: editingContact, input, session: props.session })
          return
        }
        throw err
      }
    }
    emit('close')
  } catch (err) {
    const message = err instanceof ApiRequestError ? err.message : t('contacts.saveFailed')
    // With the editor gone there is nowhere left on it to show this.
    if (gone) contactsStore.error = message
    else saveError.value = message
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="detail-card edit-card">
    <div class="edit-card__header">
      <div class="edit-card__header-main">
        <h2>{{ isCreating ? $t('contacts.newContact') : $t('contacts.editTitle') }}</h2>
        <div class="edit-card__actions">
          <button type="button" class="btn btn-ghost" :disabled="saving" @click="emit('close')">{{ $t('common.cancel') }}</button>
          <button
            type="button"
            class="btn btn-primary"
            :disabled="saving || conflicts.reapplying.value || nameMissing || !!dateError"
            @click="saveContact"
          >
            {{ saving ? $t('common.saving') : $t('common.save') }}
          </button>
        </div>
      </div>
      <p v-if="saveError" class="edit-form__error">{{ saveError }}</p>
    </div>

    <form class="edit-form" @submit.prevent="saveContact">
      <div v-if="isCreating && contactsStore.writableBooks.length > 1" class="form-group">
        <label for="new-contact-book">{{ $t('contacts.book') }}</label>
        <select id="new-contact-book" v-model="createBookId" class="select">
          <option v-for="b in contactsStore.writableBooks" :key="b.id" :value="b.id">{{ b.displayName }}</option>
        </select>
      </div>

      <div class="photo-row">
        <ContactAvatar class="photo-row__avatar" :contact="previewContact" :preview-src="previewSrc" />
        <label class="btn btn-secondary btn-sm">
          {{ $t('contacts.choosePhoto') }}
          <input type="file" accept="image/*" hidden @change="onPhoto" />
        </label>
        <button v-if="showRemovePhoto" type="button" class="btn btn-ghost btn-sm" @click="photo = null">
          {{ $t('common.remove') }}
        </button>
        <span v-if="photoError" class="edit-form__error">{{ photoError }}</span>
      </div>

      <div class="form-row">
        <div class="form-group flex-1">
          <label>{{ $t('contacts.firstName') }}</label>
          <input v-model="form.name.given" type="text" class="input" :placeholder="$t('contacts.firstNamePh')" />
        </div>
        <div class="form-group flex-1">
          <label>{{ $t('contacts.lastName') }}</label>
          <input v-model="form.name.family" type="text" class="input" :placeholder="$t('contacts.lastNamePh')" />
        </div>
      </div>

      <div class="form-row">
        <div class="form-group flex-1">
          <label>{{ $t('contacts.prefix') }}</label>
          <input v-model="form.name.prefix" type="text" class="input" :placeholder="$t('contacts.prefixPh')" />
        </div>
        <div class="form-group flex-1">
          <label>{{ $t('contacts.middle') }}</label>
          <input v-model="form.name.additional" type="text" class="input" :placeholder="$t('contacts.middlePh')" />
        </div>
        <div class="form-group flex-1">
          <label>{{ $t('contacts.suffix') }}</label>
          <input v-model="form.name.suffix" type="text" class="input" :placeholder="$t('contacts.suffixPh')" />
        </div>
      </div>

      <div class="form-row">
        <div class="form-group flex-1">
          <label>{{ $t('contact.nickname') }}</label>
          <input v-model="form.nickname" type="text" class="input" :placeholder="$t('contacts.nicknamePh')" />
        </div>
        <div class="form-group flex-1">
          <label>{{ $t('contacts.fullName') }}</label>
          <input v-model="form.fullName" type="text" class="input" :placeholder="$t('contacts.fullNamePh')" />
        </div>
      </div>

      <div class="form-row">
        <div class="form-group flex-1">
          <label>{{ $t('contact.org') }}</label>
          <input v-model="form.org" type="text" class="input" :placeholder="$t('contacts.orgPh')" />
        </div>
        <div class="form-group flex-1">
          <label>{{ $t('contacts.jobTitle') }}</label>
          <input v-model="form.title" type="text" class="input" :placeholder="$t('contacts.jobTitlePh')" />
        </div>
      </div>

      <!-- Email Rows -->
      <div class="form-section">
        <div class="form-section__header">
          <label>{{ $t('contacts.emailAddresses') }}</label>
          <button type="button" class="btn-text" @click="addEmail">{{ $t('contacts.addEmail') }}</button>
        </div>
        <div v-for="(em, idx) in form.emails" :key="idx" class="multi-row">
          <select
            :value="primaryType(em.types, EMAIL_TYPES)"
            class="select select-sm"
            :aria-label="$t('contacts.emailType')"
            @change="onType(em, EMAIL_TYPES, $event)"
          >
            <option value="">{{ $t('contacts.otherType') }}</option>
            <option v-for="t in EMAIL_TYPES" :key="t" :value="t">{{ typeName(t) }}</option>
          </select>
          <input v-model="em.value" type="email" class="input flex-1" :placeholder="$t('contacts.emailPh')" />
          <button type="button" class="icon-remove-btn" :aria-label="$t('contacts.removeEmail')" @click="form.emails.splice(idx, 1)">
            ×
          </button>
        </div>
      </div>

      <!-- Phone Rows -->
      <div class="form-section">
        <div class="form-section__header">
          <label>{{ $t('contacts.phoneNumbers') }}</label>
          <button type="button" class="btn-text" @click="addPhone">{{ $t('contacts.addPhone') }}</button>
        </div>
        <div v-for="(ph, idx) in form.phones" :key="idx" class="multi-row">
          <select
            :value="primaryType(ph.types, PHONE_TYPES)"
            class="select select-sm"
            :aria-label="$t('contacts.phoneType')"
            @change="onType(ph, PHONE_TYPES, $event)"
          >
            <option value="">{{ $t('contacts.otherType') }}</option>
            <option v-for="t in PHONE_TYPES" :key="t" :value="t">{{ typeName(t) }}</option>
          </select>
          <input v-model="ph.value" type="tel" class="input flex-1" :placeholder="$t('contacts.phonePh')" />
          <button type="button" class="icon-remove-btn" :aria-label="$t('contacts.removePhone')" @click="form.phones.splice(idx, 1)">
            ×
          </button>
        </div>
      </div>

      <!-- Website Rows -->
      <div class="form-section">
        <div class="form-section__header">
          <label>{{ $t('contacts.websites') }}</label>
          <button type="button" class="btn-text" @click="addUrl">{{ $t('contacts.addUrl') }}</button>
        </div>
        <div v-for="(u, idx) in form.urls" :key="idx" class="multi-row">
          <select
            :value="primaryType(u.types, URL_TYPES)"
            class="select select-sm"
            :aria-label="$t('contacts.urlType')"
            @change="onType(u, URL_TYPES, $event)"
          >
            <option value="">{{ $t('contacts.otherType') }}</option>
            <option v-for="t in URL_TYPES" :key="t" :value="t">{{ typeName(t) }}</option>
          </select>
          <input v-model="u.value" type="text" class="input flex-1" placeholder="https://example.com" />
          <button type="button" class="icon-remove-btn" :aria-label="$t('contacts.removeUrl')" @click="form.urls.splice(idx, 1)">
            ×
          </button>
        </div>
      </div>

      <!-- Address Rows -->
      <div class="form-section">
        <div class="form-section__header">
          <label>{{ $t('contacts.postalAddresses') }}</label>
          <button type="button" class="btn-text" @click="addAddress">{{ $t('contacts.addAddress') }}</button>
        </div>
        <div v-for="(ad, idx) in form.addresses" :key="idx" class="address-box">
          <div class="address-box__header">
            <select
              :value="primaryType(ad.types, ADDRESS_TYPES)"
              class="select select-sm"
              :aria-label="$t('contacts.addressType')"
              @change="onType(ad, ADDRESS_TYPES, $event)"
            >
              <option value="">{{ $t('contacts.otherType') }}</option>
              <option v-for="t in ADDRESS_TYPES" :key="t" :value="t">{{ typeName(t) }}</option>
            </select>
            <button type="button" class="icon-remove-btn" :aria-label="$t('contacts.removeAddress')" @click="form.addresses.splice(idx, 1)">
              ×
            </button>
          </div>
          <input v-model="ad.street" type="text" class="input" :placeholder="$t('contacts.street')" />
          <input v-model="ad.extended" type="text" class="input" :placeholder="$t('contacts.extended')" />
          <div v-if="settings.addressFormat === 'us'" class="form-row">
            <input v-model="ad.locality" type="text" class="input flex-1" :placeholder="$t('contacts.city')" />
            <input v-model="ad.region" type="text" class="input flex-1" :placeholder="$t('contacts.state')" />
            <input v-model="ad.postalCode" type="text" class="input flex-1" :placeholder="$t('contacts.zip')" />
          </div>
          <div v-else class="form-row">
            <input v-model="ad.postalCode" type="text" class="input flex-1" :placeholder="$t('contacts.postalCode')" />
            <input v-model="ad.locality" type="text" class="input flex-1" :placeholder="$t('contacts.city')" />
            <input v-model="ad.region" type="text" class="input flex-1" :placeholder="$t('contacts.region')" />
          </div>
          <input v-model="ad.country" type="text" class="input" :placeholder="$t('common.country')" />
        </div>
      </div>

      <div class="form-row">
        <div class="form-group flex-1">
          <label>{{ $t('contact.birthday') }}</label>
          <input v-model="form.birthday" type="text" class="input" :placeholder="$t('contacts.birthdayPh')" />
        </div>
        <div class="form-group flex-1">
          <label>{{ $t('contact.anniversary') }}</label>
          <input v-model="form.anniversary" type="text" class="input" placeholder="2015-06-20" />
        </div>
      </div>
      <p v-if="dateError" class="edit-form__error">{{ dateError }}</p>

      <!-- Groups -->
      <div class="form-section">
        <div class="form-section__header">
          <label>{{ $t('contact.groups') }}</label>
        </div>
        <div v-if="form.categories.length" class="chips">
          <span v-for="g in form.categories" :key="g" class="chip">
            {{ g }}
            <button
              type="button"
              :aria-label="$t('contacts.removeGroup')"
              @click="form.categories.splice(form.categories.indexOf(g), 1)"
            >
              ×
            </button>
          </span>
        </div>
        <input
          v-model="newCategory"
          type="text"
          class="input"
          list="group-suggestions"
          :placeholder="$t('contacts.addToGroupPh')"
          @keydown.enter.prevent="addCategory()"
          @change="addCategory()"
        />
        <datalist id="group-suggestions">
          <option v-for="g in categorySuggestions" :key="g" :value="g" />
        </datalist>
      </div>

      <div class="form-group">
        <label>{{ $t('contact.notes') }}</label>
        <textarea v-model="form.notes" class="input textarea" rows="3" :placeholder="$t('contacts.notesPh')"></textarea>
      </div>
    </form>
  </div>
</template>

<style scoped src="../../styles/contacts-shared.css"></style>

<style scoped>
/* Edit Form */
.edit-card__header {
  position: sticky;
  top: -1.5rem;
  z-index: 10;
  background: var(--color-surface);
  margin-top: -1.5rem;
  padding-top: 1.5rem;
  padding-bottom: 1rem;
  border-bottom: 1px solid var(--color-border);
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.edit-card__header-main {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
}

.edit-card__header h2 {
  margin: 0;
  font-size: 1.2rem;
  font-weight: 600;
  color: var(--color-text);
}

.edit-card__actions {
  display: flex;
  gap: 0.5rem;
  flex-shrink: 0;
}

.edit-form {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.form-row {
  display: flex;
  gap: 0.75rem;
}

.form-group {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}

.form-group label {
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--color-text-muted);
}

.flex-1 {
  flex: 1;
}

.form-section {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding: 0.85rem;
  background: var(--color-surface-hover);
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
}

.form-section__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.form-section__header label {
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--color-text);
}

.multi-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.address-box {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding: 0.75rem;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
}

.address-box__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

/* base.css gives inputs a border and colours but no padding or sizing, so the
   editor's .input/.select/.textarea need their own (.select-sm below tightens
   the type selects). */
.input,
.select {
  padding: 0.5rem 0.65rem;
  box-sizing: border-box;
  min-width: 0;
}

.input {
  width: 100%;
}

.textarea {
  resize: vertical;
  line-height: 1.4;
}

.select-sm {
  padding: 0.35rem 0.5rem;
  font-size: 0.8rem;
}

.photo-row {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  flex-wrap: wrap;
}

.photo-row__avatar {
  width: 64px;
  height: 64px;
  border-radius: 50%;
  background: var(--color-primary-soft);
  color: var(--color-primary);
  font-size: 1.2rem;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.edit-form__error {
  margin: 0;
  font-size: 0.82rem;
}
</style>
