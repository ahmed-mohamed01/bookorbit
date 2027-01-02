import type { RouteLocation, RouteRecordRaw } from 'vue-router'
import { Permission } from '@bookorbit/types'
import { i18n } from '@/i18n'

const t = i18n.global.t

export const forkJobsActivityRoutes: RouteRecordRaw[] = [
  {
    path: 'requests/:id',
    name: 'jobs-request-detail',
    component: () => import('@/features/book-requests/components/RequestDetailPanel.vue'),
    meta: { title: () => t('titles.jobs') },
  },
]

function settingsMeta(titleKey: string) {
  return { maxWidth: 'max-w-6xl', title: () => t(titleKey) }
}

function adminSettingsMeta(titleKey: string) {
  return { ...settingsMeta(titleKey), requiredPermission: Permission.ManageAppSettings, permissionFallback: 'settings-account-profile' }
}

/** Sections that got a page of their own, by the anchor they had on the page they left. */
const MOVED_SECTIONS: Record<string, string> = {
  '#fork-cover-thumbnails': 'settings-fork-general',
  '#story-guide-settings-heading': 'settings-fork-story-guide',
  '#fork-discover-ai': 'settings-fork-discovery',
}

/** The router carries the query and the anchor over, unless the anchor picked the page. */
function redirectTo(name: string) {
  return (to: RouteLocation) => {
    const moved = MOVED_SECTIONS[to.hash]
    return moved ? { name: moved, hash: '' } : { name }
  }
}

/** Settings > Fork settings, then the addresses these pages had before they moved there. */
export const forkSettingsRoutes: RouteRecordRaw[] = [
  {
    path: 'fork/general',
    name: 'settings-fork-general',
    component: () => import('@/features/cover-thumbnails/components/CoverThumbnailBackfillSettings.vue'),
    meta: adminSettingsMeta('forkSettings.general.title'),
  },
  {
    path: 'fork/audiobookshelf',
    name: 'settings-audiobookshelf',
    component: () => import('@/features/audiobookshelf/components/AudiobookshelfSettings.vue'),
    props: { embedded: true },
    meta: {
      ...settingsMeta('settings.integrations.tabs.audiobookshelf'),
      requiredPermission: Permission.AudiobookshelfSync,
      permissionFallback: 'settings-account-profile',
    },
  },
  {
    path: 'fork/edition-sync',
    name: 'settings-fork',
    component: () => import('@/features/settings/ForkSettings.vue'),
    meta: settingsMeta('forkSettings.editionSync.title'),
  },
  {
    path: 'fork/story-guide',
    name: 'settings-fork-story-guide',
    component: () => import('@/features/story-guide-tab/components/StoryGuidePipelineSettings.vue'),
    meta: adminSettingsMeta('forkSettings.storyGuide.title'),
  },
  {
    path: 'fork/discovery',
    name: 'settings-fork-discovery',
    component: () => import('@/features/recommendations/settings/DiscoveryEngineSettings.vue'),
    meta: {
      ...settingsMeta('forkSettings.discovery.title'),
      requiredPermission: [Permission.ManageMetadataConfig, Permission.ManageAppSettings],
      permissionFallback: 'settings-account-profile',
    },
  },
  {
    path: 'fork/audio-conversion',
    name: 'settings-audio-convert',
    component: () => import('@/features/audio-convert/components/AudioConvertSettingsSection.vue'),
    meta: adminSettingsMeta('audioConvert.settings.heading'),
  },
  {
    path: 'fork/watchlist',
    name: 'settings-admin-monitored',
    component: () => import('@/features/settings/MonitoredSettings.vue'),
    meta: adminSettingsMeta('titles.system.monitored'),
  },
  {
    path: 'fork/web-serials',
    name: 'settings-admin-web-serials',
    component: () => import('@/features/web-serials/components/WebSerialsSettings.vue'),
    meta: adminSettingsMeta('webSerials.admin.title'),
  },
  {
    path: 'fork/lectern',
    name: 'settings-fork-admin',
    component: () => import('@/features/settings/ForkAdminSettings.vue'),
    meta: settingsMeta('forkSettings.lectern.title'),
  },
  { path: 'fork', redirect: redirectTo('settings-fork') },
  { path: 'audiobookshelf', redirect: { name: 'settings-audiobookshelf' } },
  { path: 'audio-conversion', redirect: { name: 'settings-audio-convert' } },
  { path: 'admin/monitored', redirect: { name: 'settings-admin-monitored' } },
  { path: 'admin/web-serials', redirect: { name: 'settings-admin-web-serials' } },
  { path: 'fork-settings', redirect: redirectTo('settings-fork-admin') },
]

export const forkLibraryRoutes: RouteRecordRaw[] = [
  {
    path: '/discover',
    name: 'recommendations',
    component: () => import('@/features/recommendations/views/DiscoverView.vue'),
    meta: { titleRow: true, title: () => t('titles.discover') },
  },
  {
    path: '/discover/list/:id',
    name: 'recommendations-header',
    component: () => import('@/features/recommendations/views/DiscoverHeaderView.vue'),
    meta: { titleRow: true, title: () => t('recommendations.browse.listTitle') },
  },
  {
    path: '/discover/awards/:awardId',
    name: 'recommendations-award',
    component: () => import('@/features/recommendations/views/DiscoverAwardView.vue'),
    meta: { titleRow: true, title: () => t('recommendations.awards.title') },
  },
  {
    path: '/monitored',
    redirect: (to) => ({ path: '/watchlist', query: to.query, hash: to.hash }),
  },
  {
    path: '/monitored/authors/:id',
    redirect: (to) => ({ path: `/watchlist/authors/${String(to.params.id)}`, query: to.query, hash: to.hash }),
  },
  {
    path: '/watchlist',
    name: 'monitored',
    component: () => import('@/features/monitored/views/MonitoredView.vue'),
    meta: { title: () => t('titles.monitored') },
  },
  {
    path: '/watchlist/authors/:id',
    name: 'monitored-author',
    component: () => import('@/features/monitored/views/MonitoredAuthorDetailView.vue'),
    meta: { title: () => t('titles.monitoredAuthor') },
  },
  {
    path: '/web-serials',
    name: 'web-serials',
    component: () => import('@/features/web-serials/WebSerialsPage.vue'),
    meta: { requiredPermission: Permission.WebSerialAccess, title: () => t('titles.webSerials') },
  },
  {
    path: '/web-serials/queue',
    name: 'web-serials-queue',
    redirect: { name: 'web-serials', query: { tab: 'queue' } },
  },
]

export const forkToolRoutes: RouteRecordRaw[] = [
  // Fork: Convert to M4B.
  {
    path: 'convert-m4b',
    name: 'tools-convert-m4b',
    component: () => import('@/features/audio-convert/views/AudioConvertView.vue'),
    meta: { title: () => t('audioConvert.tool.title') },
  },
]
