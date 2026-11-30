import { ref } from 'vue'
import { useStorage } from '@vueuse/core'
import { shownFacts, type ProfileFact, type ProfileSection } from '../lib/story-guide-card'

function toggled(set: Set<string>, key: string) {
  const next = new Set(set)
  if (!next.delete(key)) next.add(key)
  return next
}

/** Folded sections persist per browser; expanded sections and opened lines last as long as the card. */
export function useProfileCardState() {
  const folded = useStorage<string[]>('bookorbit:story-guide-folded-sections', [])
  const expandedSections = ref(new Set<string>())
  const openLines = ref(new Set<string>())

  function isFolded(id: string) {
    return folded.value.includes(id)
  }

  function toggleFold(id: string) {
    folded.value = isFolded(id) ? folded.value.filter((entry) => entry !== id) : [...folded.value, id]
  }

  function isExpanded(section: ProfileSection) {
    return expandedSections.value.has(section.id)
  }

  function toggleAll(section: ProfileSection) {
    expandedSections.value = toggled(expandedSections.value, section.id)
  }

  function visibleFacts(section: ProfileSection) {
    return shownFacts(section.facts, isExpanded(section))
  }

  function lineKey(section: ProfileSection, fact: ProfileFact) {
    return `${section.id}:${fact.key}`
  }

  function isLineOpen(section: ProfileSection, fact: ProfileFact) {
    return openLines.value.has(lineKey(section, fact))
  }

  function toggleLine(section: ProfileSection, fact: ProfileFact) {
    openLines.value = toggled(openLines.value, lineKey(section, fact))
  }

  return { isFolded, toggleFold, isExpanded, toggleAll, visibleFacts, isLineOpen, toggleLine }
}
