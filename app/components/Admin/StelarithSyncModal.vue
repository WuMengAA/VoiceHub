<template>
  <Teleport to="body">
    <Transition
      enter-active-class="transition duration-200 ease-out"
      enter-from-class="opacity-0"
      enter-to-class="opacity-100"
      leave-active-class="transition duration-150 ease-in"
      leave-from-class="opacity-100"
      leave-to-class="opacity-0"
    >
      <div
        v-if="show"
        class="fixed inset-0 z-[90] flex items-center justify-center p-4 bg-bg-primary-80 backdrop-blur-sm"
        @click="$emit('close')"
      >
        <div
          class="w-full max-w-2xl max-h-[90vh] overflow-hidden rounded-2xl border border-border-secondary bg-bg-secondary shadow-2xl flex flex-col"
          @click.stop
        >
          <div class="flex items-start justify-between gap-4 px-6 py-5 border-b border-border-secondary">
            <div class="flex items-start gap-3 min-w-0">
              <div class="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary-10 text-primary">
                <Icon name="cloud-upload" :size="20" />
              </div>
              <div class="min-w-0">
                <h3 class="text-lg font-bold text-text-primary">{{ t.title }}</h3>
                <p class="mt-1 text-xs text-text-tertiary">{{ t.subtitle }}</p>
              </div>
            </div>
            <button
              class="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-text-tertiary transition-colors hover:bg-bg-tertiary hover:text-text-primary"
              type="button"
              :title="t.close"
              @click="$emit('close')"
            >
              <Icon name="x" :size="18" />
            </button>
          </div>

          <div class="flex-1 overflow-y-auto px-6 py-5 space-y-5">
            <div v-if="loading" class="py-12 text-center text-sm text-text-tertiary">{{ t.loading }}</div>
            <div v-else-if="error" class="py-10 text-center space-y-3">
              <p class="text-sm text-text-secondary">{{ error }}</p>
              <button
                class="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white"
                type="button"
                @click="loadStatus()"
              >
                {{ currentLocale.startsWith('zh') ? '重试' : 'Retry' }}
              </button>
            </div>

            <template v-else-if="status">
              <!-- 星集控账号 -->
              <section class="rounded-2xl border border-border-secondary bg-bg-primary-30 p-4 space-y-3">
                <div class="flex items-center justify-between gap-3">
                  <h4 class="text-sm font-bold text-text-primary">{{ t.sectionAccount }}</h4>
                  <span
                    class="rounded-full px-2.5 py-1 text-[11px] font-semibold"
                    :class="account ? 'bg-success-10 text-success' : 'bg-bg-tertiary text-text-tertiary'"
                  >
                    {{ account ? t.bound : t.unbound }}
                  </span>
                </div>

                <div v-if="account" class="space-y-2">
                  <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div class="rounded-xl bg-bg-secondary p-3">
                      <div class="text-[10px] font-semibold uppercase tracking-wide text-text-tertiary">{{ t.accountRole }}</div>
                      <div class="mt-1 text-sm font-semibold text-text-primary truncate">{{ account.displayName }}</div>
                      <div class="text-xs text-text-tertiary truncate">@{{ account.username }}</div>
                    </div>
                    <div class="rounded-xl bg-bg-secondary p-3 space-y-1">
                      <div class="text-[10px] font-semibold uppercase tracking-wide text-text-tertiary">{{ t.campus }}</div>
                      <div class="text-sm font-semibold text-text-primary truncate">{{ account.campusName || t.noCampus }}</div>
                      <div class="text-xs text-text-tertiary">{{ t.boundAt }}: {{ formatDateTime(account.boundAt) }}</div>
                    </div>
                  </div>
                  <div class="flex justify-end gap-2">
                    <template v-if="confirmUnbind">
                      <button
                        class="rounded-lg border border-border-secondary px-3 py-1.5 text-xs text-text-secondary"
                        type="button"
                        :disabled="busy === 'unbind'"
                        @click="confirmUnbind = false"
                      >
                        {{ t.cancel }}
                      </button>
                      <button
                        class="rounded-lg bg-error px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                        type="button"
                        :disabled="busy === 'unbind' || !canSync"
                        @click="handleUnbind"
                      >
                        {{ busy === 'unbind' ? t.unbinding : t.unbindConfirm }}
                      </button>
                    </template>
                    <button
                      v-else
                      class="rounded-lg border border-border-secondary px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary disabled:opacity-50"
                      type="button"
                      :disabled="!canSync"
                      @click="confirmUnbind = true"
                    >
                      {{ t.unbind }}
                    </button>
                  </div>
                </div>

                <form v-else class="space-y-3" @submit.prevent="handleBind">
                  <p class="text-xs leading-5 text-text-tertiary">{{ t.accountHint }}</p>
                  <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label class="block text-xs font-medium text-text-secondary">
                      {{ t.username }}
                      <input
                        v-model="username"
                        class="mt-1.5 w-full rounded-xl border border-border-secondary bg-bg-secondary px-3 py-2 text-sm text-text-primary outline-none focus:border-primary"
                        type="text"
                        autocomplete="username"
                        :placeholder="t.usernamePlaceholder"
                        :disabled="busy === 'bind' || !canSync"
                      >
                    </label>
                    <label class="block text-xs font-medium text-text-secondary">
                      {{ t.password }}
                      <input
                        v-model="password"
                        class="mt-1.5 w-full rounded-xl border border-border-secondary bg-bg-secondary px-3 py-2 text-sm text-text-primary outline-none focus:border-primary"
                        type="password"
                        autocomplete="current-password"
                        :placeholder="t.passwordPlaceholder"
                        :disabled="busy === 'bind' || !canSync"
                      >
                    </label>
                  </div>
                  <div class="flex justify-end">
                    <button
                      class="rounded-lg bg-primary px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                      type="submit"
                      :disabled="busy === 'bind' || !canSync || !username.trim() || !password"
                    >
                      {{ busy === 'bind' ? t.binding : t.bind }}
                    </button>
                  </div>
                </form>
              </section>

              <!-- 云端服务配对 -->
              <section class="rounded-2xl border border-border-secondary bg-bg-primary-30 p-4 space-y-3">
                <div class="flex items-center justify-between gap-3">
                  <h4 class="text-sm font-bold text-text-primary">{{ t.sectionBridge }}</h4>
                  <span
                    class="rounded-full px-2.5 py-1 text-[11px] font-semibold"
                    :class="status.bridge.configured ? 'bg-success-10 text-success' : 'bg-bg-tertiary text-text-tertiary'"
                  >
                    {{ status.bridge.configured ? t.connected : t.notConnected }}
                  </span>
                </div>
                <p class="text-xs leading-5 text-text-tertiary">{{ t.bridgeHint }}</p>
                <form class="space-y-3" @submit.prevent="handleSave">
                  <label class="block text-xs font-medium text-text-secondary">
                    {{ t.baseUrl }}
                    <input
                      v-model="form.baseUrl"
                      class="mt-1.5 w-full rounded-xl border border-border-secondary bg-bg-secondary px-3 py-2 text-sm text-text-primary outline-none focus:border-primary disabled:opacity-60"
                      type="url"
                      :placeholder="t.baseUrlPlaceholder"
                      :disabled="!canConfig || busy === 'save'"
                      @input="pingResult = null"
                    >
                  </label>
                  <label class="block text-xs font-medium text-text-secondary">
                    {{ t.bridgeToken }}
                    <input
                      v-model="form.bridgeToken"
                      class="mt-1.5 w-full rounded-xl border border-border-secondary bg-bg-secondary px-3 py-2 text-sm text-text-primary outline-none focus:border-primary disabled:opacity-60"
                      type="password"
                      autocomplete="new-password"
                      :placeholder="status.bridge.hasToken ? t.bridgeTokenKeep : t.bridgeTokenPlaceholder"
                      :disabled="!canConfig || busy === 'save'"
                      @input="pingResult = null"
                    >
                  </label>
                  <p v-if="!canConfig" class="rounded-lg bg-bg-tertiary px-3 py-2 text-xs text-text-tertiary">
                    {{ t.noConfigPermission }}
                  </p>
                  <div class="flex flex-wrap items-center justify-end gap-2">
                    <button
                      class="rounded-lg border border-border-secondary px-3 py-1.5 text-xs font-semibold text-text-secondary hover:text-text-primary disabled:opacity-50"
                      type="button"
                      :disabled="!status.bridge.configured || busy === 'ping'"
                      @click="handlePing"
                    >
                      {{ busy === 'ping' ? t.pinging : t.ping }}
                    </button>
                    <button
                      v-if="canConfig"
                      class="rounded-lg bg-primary px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                      type="submit"
                      :disabled="busy === 'save' || !form.baseUrl.trim()"
                    >
                      {{ busy === 'save' ? t.saving : t.save }}
                    </button>
                  </div>
                </form>
                <p v-if="pingResult" class="rounded-lg bg-success-10 px-3 py-2 text-xs font-medium text-success">
                  {{ t.pingOkDetail(pingResult.version) }}
                </p>
              </section>

              <!-- 排期双向同步 -->
              <section class="rounded-2xl border border-border-secondary bg-bg-primary-30 p-4 space-y-3">
                <div class="flex items-center justify-between gap-3">
                  <h4 class="text-sm font-bold text-text-primary">{{ t.sectionSync }}</h4>
                  <span class="text-xs text-text-tertiary">
                    {{ t.lastSync }}:
                    {{ status.bridge.lastSyncAt ? formatDateTime(status.bridge.lastSyncAt) : t.neverSynced }}
                  </span>
                </div>
                <p class="text-xs leading-5 text-text-tertiary">{{ t.syncHint(status.schedule.days) }}</p>
                <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-bg-secondary px-3 py-2.5">
                  <div class="text-xs text-text-secondary">
                    <div>{{ t.scheduleCount(status.schedule.count) }}</div>
                    <div class="mt-0.5 text-text-tertiary">
                      {{ status.schedule.windowStart }} ~ {{ status.schedule.windowEnd }}
                    </div>
                  </div>
                  <button
                    class="rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
                    type="button"
                    :disabled="busy === 'sync' || !status.bridge.configured || !canSync"
                    @click="handleSync"
                  >
                    {{ busy === 'sync' ? t.syncing : t.sync }}
                  </button>
                </div>

                <div v-if="syncResult" class="space-y-1 rounded-xl border border-border-secondary bg-bg-secondary px-3 py-2.5 text-xs">
                  <div class="font-semibold text-text-primary">{{ directionText(syncResult.direction) }}</div>
                  <div class="text-text-secondary">
                    {{ t.syncResultCounts(syncResult.localCount, syncResult.cloudBeforeCount, syncResult.cloudAfterCount) }}
                  </div>
                  <div v-if="syncResult.pulledUpdates > 0" class="text-text-secondary">
                    {{ t.pulledCount(syncResult.pulledUpdates) }}
                  </div>
                  <div v-if="syncResult.conflict" class="text-warning">{{ t.conflictNote }}</div>
                </div>
              </section>
            </template>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup>
import { computed, reactive, ref, watch } from 'vue'
import Icon from '~/components/UI/Icon.vue'
import { useLocale } from '~/utils/locale'
import { usePermissions } from '~/composables/usePermissions'
import { useToast } from '~/composables/useToast'

const props = defineProps({
  show: {
    type: Boolean,
    default: false
  }
})
const emit = defineEmits(['close'])

const { stelarithBridge, currentLocale } = useLocale()
const t = computed(() => stelarithBridge.value || {})
const { can } = usePermissions()
const toast = useToast()

const canRead = computed(() => can('schedule:read'))
const canSync = computed(() => can('schedule:write'))
const canConfig = computed(() => can('system-settings:write'))

const status = ref(null)
const loading = ref(false)
const error = ref('')
const busy = ref('')
const username = ref('')
const password = ref('')
const confirmUnbind = ref(false)
const pingResult = ref(null)
const syncResult = ref(null)
const form = reactive({ baseUrl: '', bridgeToken: '' })

const account = computed(() => status.value?.account || null)

const messageOf = (err, fallback) =>
  err?.data?.message || err?.statusMessage || err?.message || fallback

const formatDateTime = (value) => {
  if (!value) return t.value.neverSynced || ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return new Intl.DateTimeFormat(currentLocale.value || 'zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Shanghai'
  }).format(date)
}

const directionText = (direction) => {
  if (direction === 'voicehub_to_cloud') return t.value.directionPush
  if (direction === 'cloud_to_voicehub') return t.value.directionPull
  return t.value.directionSame
}

const loadStatus = async (silent = false) => {
  if (!canRead.value) {
    error.value = t.value.noConfigPermission || t.value.loadFailed
    return
  }
  if (!silent) {
    loading.value = true
    error.value = ''
  }
  try {
    const res = await $fetch('/api/admin/stelarith/status')
    status.value = res
    form.baseUrl = res.bridge.baseUrl || ''
    form.bridgeToken = ''
  } catch (err) {
    if (!silent) error.value = messageOf(err, t.value.loadFailed)
  } finally {
    if (!silent) loading.value = false
  }
}

const handleBind = async () => {
  if (busy.value) return
  busy.value = 'bind'
  try {
    const res = await $fetch('/api/admin/stelarith/account/bind', {
      method: 'POST',
      body: { username: username.value.trim(), password: password.value }
    })
    if (status.value) status.value.account = res.account
    username.value = ''
    password.value = ''
    confirmUnbind.value = false
    toast.success(t.value.accountBound)
  } catch (err) {
    toast.error(messageOf(err, t.value.accountBindFailed))
  } finally {
    busy.value = ''
  }
}

const handleUnbind = async () => {
  if (busy.value) return
  busy.value = 'unbind'
  try {
    await $fetch('/api/admin/stelarith/account/unbind', { method: 'POST' })
    if (status.value) status.value.account = null
    confirmUnbind.value = false
    toast.success(t.value.accountUnbound)
  } catch (err) {
    toast.error(messageOf(err, t.value.unbindFailed))
  } finally {
    busy.value = ''
  }
}

const handleSave = async () => {
  if (busy.value) return
  busy.value = 'save'
  try {
    const body = { baseUrl: form.baseUrl.trim() }
    if (form.bridgeToken.trim()) body.bridgeToken = form.bridgeToken.trim()
    const res = await $fetch('/api/admin/stelarith/config', { method: 'PUT', body })
    if (status.value) status.value.bridge = res.bridge
    form.baseUrl = res.bridge.baseUrl || ''
    form.bridgeToken = ''
    pingResult.value = null
    toast.success(t.value.saved)
  } catch (err) {
    toast.error(messageOf(err, t.value.saveFailed))
  } finally {
    busy.value = ''
  }
}

const handlePing = async () => {
  if (busy.value) return
  busy.value = 'ping'
  try {
    const res = await $fetch('/api/admin/stelarith/ping', { method: 'POST' })
    pingResult.value = res
    toast.success(t.value.pingOkDetail(res.version))
  } catch (err) {
    pingResult.value = null
    toast.error(messageOf(err, t.value.pingFailed))
  } finally {
    busy.value = ''
  }
}

const handleSync = async () => {
  if (busy.value) return
  busy.value = 'sync'
  try {
    const res = await $fetch('/api/admin/stelarith/sync', { method: 'POST' })
    syncResult.value = res
    toast.success(t.value.syncOk)
    await loadStatus(true)
  } catch (err) {
    toast.error(messageOf(err, t.value.syncFailed))
  } finally {
    busy.value = ''
  }
}

watch(
  () => props.show,
  async (visible) => {
    if (!visible) {
      confirmUnbind.value = false
      pingResult.value = null
      password.value = ''
      return
    }
    syncResult.value = null
    await loadStatus()
  },
  { immediate: true }
)
</script>