import { ArrowLeftRight, BookUser, FileAudio, GitFork, Globe, Headphones, RefreshCw, SlidersHorizontal, Smartphone, WandSparkles } from '@lucide/vue'
import { Permission } from '@bookorbit/types'
import type { SettingsNavContext, SettingsNavItem } from './settings-nav'

function allowed(...permissions: Permission[]) {
  return (context: SettingsNavContext) => context.isSuperuser || permissions.some((permission) => context.permissions.includes(permission))
}

const canManage = allowed(Permission.ManageAppSettings)

/** Everything this fork adds to Settings, behind one entry at the top of the Server group. */
export const forkSettingsNav: SettingsNavItem = {
  id: 'fork-settings',
  routeName: 'settings-fork-general',
  labelKey: 'forkSettings.title',
  icon: GitFork,
  keywords: 'fork settings',
  children: [
    {
      id: 'fork-general',
      routeName: 'settings-fork-general',
      labelKey: 'forkSettings.general.title',
      descriptionKey: 'forkSettings.general.description',
      icon: SlidersHorizontal,
      keywords: 'fork general cover thumbnails backfill missing resize upkeep',
      isVisible: canManage,
    },
    {
      id: 'audiobookshelf',
      routeName: 'settings-audiobookshelf',
      labelKey: 'settings.integrations.tabs.audiobookshelf',
      descriptionKey: 'settings.integrations.providerSubtitles.audiobookshelf',
      icon: Headphones,
      keywords: 'audiobookshelf audiobook sync listening progress sessions',
      isVisible: allowed(Permission.AudiobookshelfSync),
    },
    {
      id: 'edition-sync',
      routeName: 'settings-fork',
      labelKey: 'forkSettings.editionSync.title',
      descriptionKey: 'forkSettings.editionSync.description',
      icon: ArrowLeftRight,
      keywords: 'fork edition sync read aloud timing index whisper audiobook ebook position schedule worker queue failed retry',
      isVisible: allowed(Permission.EditionSync, Permission.ManageAppSettings),
    },
    {
      id: 'fork-story-guide',
      routeName: 'settings-fork-story-guide',
      labelKey: 'forkSettings.storyGuide.title',
      descriptionKey: 'forkSettings.storyGuide.description',
      icon: BookUser,
      keywords: 'fork story guide plus upstream standard pipeline character cards timeline',
      isVisible: canManage,
    },
    {
      id: 'fork-discovery',
      routeName: 'settings-fork-discovery',
      labelKey: 'forkSettings.discovery.title',
      descriptionKey: 'forkSettings.discovery.description',
      icon: WandSparkles,
      keywords:
        'fork discovery discover audible goodreads beyond your library recommendations suggestions marketplace sources tastes picks matching model critic reviews kirkus book marks ai ollama searxng search book lists web',
      isVisible: allowed(Permission.ManageMetadataConfig, Permission.ManageAppSettings),
    },
    {
      id: 'audio-conversion',
      routeName: 'settings-audio-convert',
      labelKey: 'audioConvert.settings.heading',
      descriptionKey: 'audioConvert.settings.navDescription',
      icon: FileAudio,
      keywords: 'audio conversion convert m4b mp3 merge chapters encode aac backup',
      isVisible: canManage,
    },
    {
      id: 'monitored',
      routeName: 'settings-admin-monitored',
      labelKey: 'settings.system.tabs.monitored',
      descriptionKey: 'settings.nav.descriptions.monitored',
      icon: RefreshCw,
      keywords: 'monitored watchlist authors refresh cooldown provider throttle release dates',
      isVisible: canManage,
    },
    {
      id: 'web-serials',
      routeName: 'settings-admin-web-serials',
      labelKey: 'webSerials.admin.title',
      descriptionKey: 'settings.nav.descriptions.webSerials',
      icon: Globe,
      keywords: 'web serials manga novel suwayomi lightnovel crawler lncrawl chapters volumes download',
      isVisible: canManage,
    },
    {
      id: 'lectern',
      routeName: 'settings-fork-admin',
      labelKey: 'forkSettings.lectern.title',
      descriptionKey: 'forkSettings.lectern.description',
      icon: Smartphone,
      keywords: 'fork settings absorb lectern settings sync devices purge export backup download',
      isVisible: () => true,
    },
  ],
}
