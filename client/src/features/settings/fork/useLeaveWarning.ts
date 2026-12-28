import { useI18n } from 'vue-i18n'
import { onBeforeRouteLeave } from 'vue-router'

/** Asks before leaving a settings page whose edits are not saved, as upstream's score weights page does. */
export function useLeaveWarning(unsaved: () => boolean): void {
  const { t } = useI18n()
  onBeforeRouteLeave(() => !unsaved() || window.confirm(t('forkSettings.leaveWarning')))
}
